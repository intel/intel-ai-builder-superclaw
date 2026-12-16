import type {
  SessionFileEntry,
  SessionFileOrigin,
  SessionFolderEntry,
} from "@different-ai/openwork-contracts/session-files";
import { fileTypeOf, isDeliverable, type FileTypeId } from "./file-type";

/** Rows a group shows before "Show all N". */
export const GROUP_CAP = 20;
/** The search box appears once the chat has more files than this. */
export const SEARCH_THRESHOLD = 20;

export const GROUP_ORDER: readonly SessionFileOrigin[] = ["generated", "attached", "workspace"];

/** `fileCount`: the files below a folder row, for the selection limit. */
export type SessionFileRow = SessionFileEntry & { type: FileTypeId; folderPath: string; fileCount?: number };

export type SessionFileGroup = { id: SessionFileOrigin; rows: SessionFileRow[] };

export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

/** Breadcrumb segments from an attached folder down to `path`, a folder inside it. */
export function folderCrumbs(rootPath: string, path: string): Array<{ name: string; path: string }> {
  const crumbs = [{ name: rootPath.split("/").at(-1) ?? rootPath, path: rootPath }];
  if (path.length <= rootPath.length) return crumbs;
  let at = rootPath;
  for (const segment of path.slice(rootPath.length + 1).split("/").filter(Boolean)) {
    at = `${at}/${segment}`;
    crumbs.push({ name: segment, path: at });
  }
  return crumbs;
}

export function toRow(entry: SessionFileEntry): SessionFileRow {
  return {
    ...entry,
    type: fileTypeOf(entry.name, entry.kind),
    folderPath: folderOf(entry.path),
    ...(entry.folder ? { fileCount: entry.folder.fileCount } : {}),
  };
}

export function matchesQuery(row: { name: string; path: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || row.name.toLowerCase().includes(q) || row.path.toLowerCase().includes(q);
}

/**
 * The three groups, in panel order, without empty ones. Generated artifacts put
 * deliverables above bulk outputs; every group is otherwise newest first.
 */
export function groupFiles(items: readonly SessionFileEntry[], query = ""): SessionFileGroup[] {
  const rows = items.map(toRow).filter((row) => matchesQuery(row, query));
  return GROUP_ORDER.map((id) => {
    const inGroup = rows.filter((row) => row.origin === id);
    inGroup.sort((a, b) => {
      if (id === "generated") {
        const rank = Number(isDeliverable(b.type)) - Number(isDeliverable(a.type));
        if (rank !== 0) return rank;
      }
      return b.lastUsedAt - a.lastUsedAt || a.name.localeCompare(b.name);
    });
    return { id, rows: inGroup };
  }).filter((group) => group.rows.length > 0);
}

/** A file inside a folder the chat has, as a row of that folder's group. */
export function folderEntryRow(entry: SessionFolderEntry, origin: SessionFileOrigin, base = ""): SessionFileRow {
  const parent = folderOf(entry.path);
  return {
    ...entry,
    origin,
    lastUsedAt: 0,
    type: fileTypeOf(entry.name, entry.kind),
    folderPath: !base ? parent : parent.length > base.length ? parent.slice(base.length + 1) : "",
  };
}

/** Files the chat can reach: each listed file, plus every file inside a listed folder. */
export function reachableFileCount(items: readonly SessionFileEntry[]): number {
  return items.reduce((count, item) => count + (item.kind === "folder" ? (item.folder?.fileCount ?? 0) : 1), 0);
}

/** Adds files found inside folders to the end of their folder's group, skipping ones already listed. */
export function mergeFolderMatches(groups: readonly SessionFileGroup[], matches: readonly SessionFileRow[]): SessionFileGroup[] {
  if (!matches.length) return [...groups];
  const listed = new Set(groups.flatMap((group) => group.rows.map((row) => row.path.toLowerCase())));
  const extra = new Map<SessionFileOrigin, SessionFileRow[]>();
  for (const match of matches) {
    const key = match.path.toLowerCase();
    if (listed.has(key)) continue;
    listed.add(key);
    const rows = extra.get(match.origin);
    if (rows) rows.push(match);
    else extra.set(match.origin, [match]);
  }
  return GROUP_ORDER.map((id) => ({
    id,
    rows: [...(groups.find((group) => group.id === id)?.rows ?? []), ...(extra.get(id) ?? [])],
  })).filter((group) => group.rows.length > 0);
}

export function cappedRows<T>(rows: readonly T[], expanded: boolean): readonly T[] {
  return expanded ? rows : rows.slice(0, GROUP_CAP);
}

/** `text` split around case-insensitive matches of `query`, for highlighting. */
export function highlightParts(text: string, query: string): Array<{ text: string; match: boolean }> {
  const q = query.trim().toLowerCase();
  if (!q) return [{ text, match: false }];
  const out: Array<{ text: string; match: boolean }> = [];
  const lower = text.toLowerCase();
  let at = 0;
  for (let hit = lower.indexOf(q); hit !== -1; hit = lower.indexOf(q, at)) {
    if (hit > at) out.push({ text: text.slice(at, hit), match: false });
    out.push({ text: text.slice(hit, hit + q.length), match: true });
    at = hit + q.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), match: false });
  return out;
}

/** Selection keys the session page sends as `[Selected file|folder: …]`. */
export function selectionKey(row: { path: string; kind: "file" | "folder" }): string {
  return `projects/${row.path}${row.kind === "folder" ? "/" : ""}`;
}
