import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js";
import { ArrowLeft, ChevronRight, Search, X } from "lucide-solid";
import type {
  SessionFileOrigin,
  SessionFolderFilter,
  SessionFolderResponse,
} from "@different-ai/openwork-contracts/session-files";
import { t } from "../../i18n";
import { GROUP_CAP, cappedRows, folderCrumbs, folderEntryRow, folderOf, type SessionFileRow } from "./session-files-model";
import { fill } from "./session-files-row";
import { VIRTUALIZE_AT, VirtualRows, focusRow } from "./session-files-virtual";

const SEARCH_DEBOUNCE_MS = 250;
const FILTERS: readonly SessionFolderFilter[] = ["all", "changed", "read"];
const FILTER_STEPS: Record<string, number | undefined> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export type LoadSessionFolder = (
  path: string,
  options: { q?: string; filter?: SessionFolderFilter },
) => Promise<SessionFolderResponse>;

export type SessionFilesFolderViewProps = {
  /** The folder row the drill-in started from. */
  rootPath: string;
  /** The folder shown now: `rootPath` or a folder below it. */
  path: string;
  /** The group the folder's row sits in; its files belong to the same group. */
  origin: SessionFileOrigin;
  /** Bumped by the panel after a delete so the listing reloads. */
  version: number;
  loadFolder: LoadSessionFolder;
  /** `null` returns to the chat's file list. */
  onNavigate: (path: string | null) => void;
  /** Leaves the folder and runs `query` over all of the chat's files. */
  onSearchAll?: (query: string) => void;
  /** `showFolder` is set when the rows can come from subfolders: a search or a filter lists recursively. */
  renderRow: (row: SessionFileRow, query: string, showFolder: boolean) => JSX.Element;
};

export function SessionFilesFolderView(props: SessionFilesFolderViewProps) {
  let scrollElement: HTMLDivElement | undefined;
  let searchInput: HTMLInputElement | undefined;
  /** Going back focuses the folder the user came out of once its parent's listing loads. */
  let focusAfterLoad: string | null = null;
  const [query, setQuery] = createSignal("");
  const [debounced, setDebounced] = createSignal("");
  const [filter, setFilter] = createSignal<SessionFolderFilter>("all");
  const recursive = () => Boolean(debounced()) || filter() !== "all";
  const [expanded, setExpanded] = createSignal(false);
  const [data, setData] = createSignal<SessionFolderResponse | null>(null);
  const [error, setError] = createSignal(false);
  let sequence = 0;

  createEffect(
    on(
      () => props.path,
      (path, previous) => {
        setQuery("");
        setDebounced("");
        setExpanded(false);
        if (previous?.startsWith(`${path}/`)) {
          focusAfterLoad = `${path}/${previous.slice(path.length + 1).split("/")[0]}`;
        } else {
          focusAfterLoad = null;
          queueMicrotask(() => searchInput?.focus());
        }
      },
    ),
  );

  createEffect(() => {
    const value = query().trim();
    const timer = setTimeout(() => setDebounced(value), value ? SEARCH_DEBOUNCE_MS : 0);
    onCleanup(() => clearTimeout(timer));
  });

  const load = async (path: string, q: string, activeFilter: SessionFolderFilter) => {
    const request = ++sequence;
    setError(false);
    try {
      const response = await props.loadFolder(path, { q: q || undefined, filter: activeFilter });
      if (request !== sequence) return;
      setData(response);
      // Focus left on the body would no longer reach the panel's keyboard shortcuts.
      if (focusAfterLoad && !focusRow(scrollElement, focusAfterLoad)) searchInput?.focus();
      focusAfterLoad = null;
    } catch {
      if (request === sequence) setError(true);
    }
  };

  createEffect(
    on(
      () => [props.path, debounced(), filter(), props.version] as const,
      ([path, q, activeFilter], previous) => {
        if (previous?.[0] !== path) setData(null);
        void load(path, q, activeFilter);
      },
    ),
  );

  const rows = createMemo(() => (data()?.entries ?? []).map((entry) => folderEntryRow(entry, props.origin, props.path)));
  const visible = () => cappedRows(rows(), expanded());
  const crumbs = createMemo(() => folderCrumbs(props.rootPath, props.path));
  const currentName = () => crumbs().at(-1)?.name ?? props.path;
  const moveFilter = (event: KeyboardEvent & { currentTarget: HTMLElement }, index: number) => {
    const step = FILTER_STEPS[event.key];
    const next = event.key === "Home" ? 0 : event.key === "End" ? FILTERS.length - 1 : step ? (index + step + FILTERS.length) % FILTERS.length : -1;
    const id = FILTERS[next];
    if (!id) return;
    event.preventDefault();
    setFilter(id);
    event.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };
  const goBack = () => props.onNavigate(props.path === props.rootPath ? null : folderOf(props.path));

  return (
    <>
      <nav aria-label={t("session_files.title")} class="mx-3 mb-2 flex min-w-0 items-center gap-1 text-label">
        <button
          type="button"
          class="flex h-6 w-6 shrink-0 items-center justify-center rounded-pill text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text"
          aria-label={t("session_files.back")}
          title={t("session_files.back")}
          onClick={goBack}
        >
          <ArrowLeft size={13} />
        </button>
        <button
          type="button"
          class="shrink-0 rounded-control px-1 text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
          onClick={() => props.onNavigate(null)}
        >
          {t("session_files.breadcrumb_root")}
        </button>
        <For each={crumbs()}>
          {(crumb, index) => (
            <>
              <ChevronRight size={11} class="shrink-0 text-dls-muted" />
              <Show
                when={index() < crumbs().length - 1}
                fallback={<span class="min-w-0 truncate font-medium text-dls-text" aria-current="location">{crumb.name}</span>}
              >
                <button
                  type="button"
                  class="min-w-0 truncate rounded-control px-1 text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
                  onClick={() => props.onNavigate(crumb.path)}
                >
                  {crumb.name}
                </button>
              </Show>
            </>
          )}
        </For>
      </nav>

      <label class="mx-3 mb-2 flex items-center gap-2 rounded-control border border-dls-border bg-dls-surface px-2 py-1.5">
        <Search size={13} class="shrink-0 text-dls-secondary" />
        <input
          ref={searchInput}
          type="search"
          value={query()}
          placeholder={fill("session_files.folder_search_placeholder", { name: currentName() })}
          aria-label={fill("session_files.folder_search_placeholder", { name: currentName() })}
          class="min-w-0 flex-1 bg-transparent text-caption text-dls-text outline-none placeholder:text-dls-muted"
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query()) {
              event.preventDefault();
              setQuery("");
            }
          }}
        />
        <Show when={props.onSearchAll}>
          {(searchAll) => (
            <button
              type="button"
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-pill text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
              aria-label={t("session_files.clear_scope")}
              title={t("session_files.clear_scope")}
              onClick={() => searchAll()(query().trim())}
            >
              <X size={12} />
            </button>
          )}
        </Show>
      </label>

      <div role="radiogroup" aria-label={t("session_files.filter_label")} class="mx-3 mb-2 flex items-center gap-1">
        <For each={FILTERS}>
          {(id, index) => (
            <button
              type="button"
              role="radio"
              aria-checked={filter() === id}
              tabindex={filter() === id ? 0 : -1}
              onKeyDown={(event) => moveFilter(event, index())}
              class={`rounded-pill px-2 py-0.5 text-label font-medium transition-colors ${
                filter() === id ? "bg-dls-selection-soft-bg text-dls-text" : "text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
              }`}
              onClick={() => setFilter(id)}
            >
              {t(`session_files.filter_${id}`)}
            </button>
          )}
        </For>
      </div>

      <div ref={scrollElement} class="relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <div>
          <Show when={!error()} fallback={
            <div class="px-2 py-2 text-label text-dls-danger-text">
              {t("session_files.load_failed")}{" "}
              <button type="button" class="underline" onClick={() => void load(props.path, debounced(), filter())}>
                {t("session_files.retry")}
              </button>
            </div>
          }>
            <Show when={data()} fallback={<p class="px-2 py-2 text-label text-dls-secondary">{t("session_files.loading")}</p>}>
              {(response) => (
                <Show
                  when={rows().length > 0}
                  fallback={
                    <p class="px-2 py-2 text-label text-dls-secondary">
                      {debounced() || filter() !== "all" ? t("session_files.no_matches") : t("session_files.folder_empty")}
                    </p>
                  }
                >
                  <Show
                    when={expanded() && rows().length > VIRTUALIZE_AT}
                    fallback={<For each={visible()}>{(row) => props.renderRow(row, debounced(), recursive())}</For>}
                  >
                    <VirtualRows items={rows()} scrollElement={() => scrollElement}>
                      {(row) => props.renderRow(row, debounced(), recursive())}
                    </VirtualRows>
                  </Show>
                  <Show when={rows().length > GROUP_CAP}>
                    <div class="flex items-center justify-between px-2 pt-1">
                      <button
                        type="button"
                        class="rounded-control px-1 py-0.5 text-label font-medium text-dls-link hover:bg-dls-hover"
                        onClick={() => setExpanded((value) => !value)}
                      >
                        {expanded()
                          ? t("session_files.show_fewer")
                          : fill("session_files.show_all", { count: rows().length.toLocaleString() })}
                      </button>
                      <Show when={!expanded()}>
                        <span class="text-tiny text-dls-secondary">
                          {fill("session_files.shown_count", { shown: GROUP_CAP, count: rows().length.toLocaleString() })}
                        </span>
                      </Show>
                    </div>
                  </Show>
                  <Show when={response().truncated}>
                    <p class="px-2 pt-1 text-tiny text-dls-secondary">
                      {fill("session_files.truncated", { count: rows().length.toLocaleString() })}
                    </p>
                  </Show>
                </Show>
              )}
            </Show>
          </Show>
        </div>
      </div>
    </>
  );
}
