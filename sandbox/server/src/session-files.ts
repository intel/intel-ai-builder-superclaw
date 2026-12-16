/**
 * Builds one chat's file list from its own history: the attachment annotations in its user
 * messages and its file tool calls (write, edit, apply_patch, read), including the calls of
 * the subagent sessions it dispatched. See `shared/contracts/src/session-files.ts`.
 *
 * Counts come only from file tools. A bash or python script that touches files is not a
 * read or a change here; the one exception is a deliverable a bash call names and that was
 * last modified while the call ran, which is listed as generated.
 */

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { ApiError } from "./errors.js";
import { resolveSafeChildPath } from "./safe-path.js";

import type {
  SessionFileEntry,
  SessionFolderEntry,
  SessionFolderFilter,
  SessionFolderResponse,
} from "@different-ai/openwork-contracts/session-files";

export type SessionMessage = { info?: unknown; parts?: unknown };

type PathActivity = {
  /** The spelling first seen, for display. */
  path: string;
  firstAction: "write" | "edit" | "read" | "select";
  firstAt: number;
  changed: boolean;
  read: boolean;
  protected: boolean;
  lastUsedAt: number;
};

type Attachment = { path: string; kind: "file" | "folder"; lastUsedAt: number };

type BashCandidate = { path: string; startedAt: number; endedAt: number };

/** `paths`, `attachments` and `deleted` are keyed by `pathId`. */
export type SessionActivity = {
  paths: Map<string, PathActivity>;
  attachments: Map<string, Attachment>;
  deleted: Set<string>;
  bashCandidates: BashCandidate[];
  /** Lowercased paths the workspace inbox wrote; a selection of one is an uploaded copy. */
  uploaded: Set<string>;
};

export function createSessionActivity(): SessionActivity {
  return { paths: new Map(), attachments: new Map(), deleted: new Set(), bashCandidates: [], uploaded: new Set() };
}

const SELECTED_SPAN = /\[Selected (file|folder): ([^\r\n]+?)\](?=\s|$|\[Selected (?:file|folder):)/g;
const PATCH_FILE_LINE = /^\*\*\*\s+(Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm;
const CHILD_SESSION_ID = /(?:task_id:\s*|<task id="|sessionI[dD]"?\s*[:=]\s*"?)(ses_[A-Za-z0-9]+)/g;
const DELIVERABLE_EXT = "docx?|xlsx?|csv|pptx?|pdf|md|html?|png|jpe?g|svg|json|txt";
// A quoted path is one token, spaces included; the rest of the text is matched unquoted.
const QUOTED_DELIVERABLE = new RegExp(`(["'])([^"'\\r\\n]*?\\.(?:${DELIVERABLE_EXT}))\\1`, "gi");
const BASH_DELIVERABLE = new RegExp(
  `(?:^|[\\s"'=(>])((?:[A-Za-z]:)?[\\w./\\\\-]*?[\\w-]+\\.(?:${DELIVERABLE_EXT}))(?=$|[\\s"')<;,|&])`,
  "gi",
);

function bashDeliverables(text: string): string[] {
  const quoted = [...text.matchAll(QUOTED_DELIVERABLE)].map((match) => match[2] ?? "");
  const rest = text.replace(QUOTED_DELIVERABLE, " ");
  return [...quoted, ...[...rest.matchAll(BASH_DELIVERABLE)].map((match) => match[1] ?? "")].filter(Boolean);
}

// Windows and macOS volumes ignore case, so `Report.md` and `report.md` are one file there.
const CASE_INSENSITIVE_FS = process.platform === "win32" || process.platform === "darwin";
export const pathId = (path: string) => (CASE_INSENSITIVE_FS ? path.toLowerCase() : path);

const OUTBOX_PREFIX = ".opencode/openwork/outbox/";

/** The Product Profiles' document reader tools, and the input holding the file each one read. */
const DOCUMENT_READERS = new Map([
  ["local_dr_read_docx", "file_path"],
  ["local_dr_read_pptx", "file_path"],
  ["local_dr_read_csv_xlsx", "path"],
]);

/** Files the app makes for its own bookkeeping, and folders the panel never lists. */
const HIDDEN_PREFIXES = ["data_protection_workspace/", "sensitive/"];

const MAX_BASH_CANDIDATES_PER_CALL = 20;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSlashes(value: string): string {
  return value.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
}

/**
 * A tool or annotation path as a workspace-relative one, or null when it points outside
 * every root, climbs out with `..`, or is something the panel hides.
 */
export function toWorkspaceRelative(raw: string, roots: readonly string[]): string | null {
  let path = normalizeSlashes(raw.trim().replace(/^file:\/\//i, ""));
  if (!path) return null;
  if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  const lower = path.toLowerCase();
  const isAbsolute = path.startsWith("/") || /^[A-Za-z]:\//.test(path);
  if (isAbsolute) {
    const root = roots
      .map((entry) => normalizeSlashes(entry))
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .find((entry) => lower.startsWith(`${entry.toLowerCase()}/`));
    if (!root) return null;
    path = path.slice(root.length + 1);
  }
  path = path.replace(/^(\.\/)+/, "");
  // The openwork outbox is where agents may put deliverables; every other hidden path stays out.
  const segments = (path.startsWith(OUTBOX_PREFIX) ? path.slice(OUTBOX_PREFIX.length) : path).split("/");
  if (!path || segments.some((segment) => !segment || segment === "." || segment === ".." || segment.startsWith("."))) {
    return null;
  }
  if (HIDDEN_PREFIXES.some((prefix) => `${path.toLowerCase()}/`.startsWith(prefix))) return null;
  return path;
}

function messageTime(message: SessionMessage): number {
  const time = asRecord(asRecord(message.info)?.time);
  const created = time?.created;
  return typeof created === "number" && Number.isFinite(created) ? created : 0;
}

function touch(
  activity: SessionActivity,
  path: string,
  action: PathActivity["firstAction"],
  at: number,
): PathActivity {
  const id = pathId(path);
  activity.deleted.delete(id);
  const current = activity.paths.get(id);
  const next = current ?? { path, firstAction: action, firstAt: at, changed: false, read: false, protected: false, lastUsedAt: at };
  if (action === "write" || action === "edit") next.changed = true;
  if (action === "read") next.read = true;
  next.lastUsedAt = Math.max(next.lastUsedAt, at);
  activity.paths.set(id, next);
  return next;
}

function forget(activity: SessionActivity, path: string): PathActivity | undefined {
  const id = pathId(path);
  const current = activity.paths.get(id);
  activity.paths.delete(id);
  activity.deleted.add(id);
  return current;
}

/** A folder upload lands under `inbox/`; a composer file upload lands at the root. */
const isUploadCopy = (activity: SessionActivity, path: string) => {
  const lower = path.toLowerCase();
  return lower.startsWith("inbox/") || activity.uploaded.has(lower);
};

/**
 * Every selection is kept as an attachment so a folder sent as a file can be settled later;
 * a selected workspace file is also a file the chat used.
 */
function recordSelection(activity: SessionActivity, kind: "file" | "folder", path: string, at: number): void {
  const id = pathId(path);
  const current = activity.attachments.get(id);
  activity.attachments.set(id, { path: current?.path ?? path, kind, lastUsedAt: Math.max(current?.lastUsedAt ?? 0, at) });
  if (kind === "file" && !isUploadCopy(activity, path)) touch(activity, path, "select", at);
}

function protectedSources(input: Record<string, unknown>, output: string): string[] {
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = asRecord(JSON.parse(output));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
  if (!parsed) return [];
  if (Array.isArray(parsed.results)) {
    return parsed.results.flatMap((entry) => {
      const record = asRecord(entry);
      return record && record.success !== false && asString(record.source_file_path) ? [asString(record.source_file_path)] : [];
    });
  }
  if (parsed.success !== true) return [];
  const source = asString(parsed.source_file_path) || asString(input.source_file_path);
  return source ? [source] : [];
}

/** The subagent sessions one session's task calls dispatched. */
export function childSessionIds(messages: readonly SessionMessage[]): string[] {
  const children = new Set<string>();
  for (const message of messages) {
    for (const rawPart of Array.isArray(message.parts) ? message.parts : []) {
      const part = asRecord(rawPart);
      if (part?.type !== "tool" || asString(part.tool).toLowerCase() !== "task") continue;
      const state = asRecord(part.state) ?? {};
      const metadataId = asString(asRecord(state.metadata)?.sessionId);
      if (metadataId) children.add(metadataId);
      for (const match of asString(state.output).matchAll(CHILD_SESSION_ID)) if (match[1]) children.add(match[1]);
    }
  }
  return [...children];
}

/**
 * The messages of a chat's sessions as one history, one part per message, in the order the
 * parts happened. A parent's read of a file its subagent wrote then folds after the write.
 */
export function inTimeOrder(histories: readonly (readonly SessionMessage[])[]): SessionMessage[] {
  const parts: { at: number; seq: number; message: SessionMessage }[] = [];
  for (const messages of histories) {
    for (const message of messages) {
      const created = messageTime(message);
      for (const part of Array.isArray(message.parts) ? message.parts : []) {
        const start = asRecord(asRecord(asRecord(part)?.state)?.time)?.start;
        const at = typeof start === "number" && Number.isFinite(start) ? start : created;
        parts.push({ at, seq: parts.length, message: { info: message.info, parts: [part] } });
      }
    }
  }
  return parts.sort((a, b) => a.at - b.at || a.seq - b.seq).map((entry) => entry.message);
}

/** Folds messages into `activity`, in the order given. */
export function collectSessionActivity(
  messages: readonly SessionMessage[],
  roots: readonly string[],
  activity: SessionActivity,
): void {
  const rel = (raw: unknown) => toWorkspaceRelative(asString(raw), roots);

  for (const message of messages) {
    const at = messageTime(message);
    const role = asString(asRecord(message.info)?.role);
    const parts = Array.isArray(message.parts) ? message.parts : [];

    for (const rawPart of parts) {
      const part = asRecord(rawPart);
      if (!part) continue;

      if (role === "user" && part.type === "text") {
        for (const match of asString(part.text).matchAll(SELECTED_SPAN)) {
          const path = rel(match[2]);
          if (path) recordSelection(activity, match[1] === "folder" ? "folder" : "file", path, at);
        }
        continue;
      }
      if (role === "user" && part.type === "file") {
        const source = asRecord(part.source);
        const path = rel(source?.path) ?? rel(part.url);
        if (path) recordSelection(activity, "file", path, at);
        continue;
      }
      if (part.type !== "tool") continue;

      const tool = asString(part.tool).toLowerCase();
      const state = asRecord(part.state) ?? {};
      const input = asRecord(state.input) ?? {};
      const output = asString(state.output);
      const startedAt = asRecord(state.time)?.start;
      const endedAt = asRecord(state.time)?.end;
      const callAt = typeof startedAt === "number" ? startedAt : at;
      const callEnd = typeof endedAt === "number" ? Math.max(endedAt, callAt) : callAt;

      if (tool === "task" || state.status !== "completed") continue;

      const readerInput = DOCUMENT_READERS.get(tool);
      if (readerInput) {
        const path = rel(input[readerInput]);
        if (path) touch(activity, path, "read", callAt);
        continue;
      }
      if (tool === "write" || tool === "edit" || tool === "multiedit" || tool === "read") {
        const path = rel(input.filePath) ?? rel(input.path) ?? rel(input.file);
        if (path) touch(activity, path, tool === "multiedit" ? "edit" : tool, callAt);
        continue;
      }
      if (tool === "apply_patch") {
        let updated: string | null = null;
        for (const match of asString(input.patchText).matchAll(PATCH_FILE_LINE)) {
          const path = rel(match[2]);
          const kind = match[1];
          if (kind === "Move to") {
            // The file now lives at the destination, and what the chat did to it moves with it.
            const moved = updated && path ? forget(activity, updated) : undefined;
            if (path) {
              const next = touch(activity, path, "edit", callAt);
              if (moved) {
                next.firstAction = moved.firstAction;
                next.firstAt = Math.min(next.firstAt, moved.firstAt);
                next.read ||= moved.read;
                next.protected ||= moved.protected;
              }
            }
            updated = null;
            continue;
          }
          updated = kind === "Update File" ? path : null;
          if (!path) continue;
          if (kind === "Delete File") forget(activity, path);
          else touch(activity, path, kind === "Add File" ? "write" : "edit", callAt);
        }
        continue;
      }
      if (tool === "run_protected_file_pipeline") {
        for (const source of protectedSources(input, output)) {
          const path = rel(source);
          if (path) touch(activity, path, "read", callAt).protected = true;
        }
        continue;
      }
      if (tool === "bash") {
        let found = 0;
        for (const raw of bashDeliverables(`${asString(input.command)}\n${output}`)) {
          const path = rel(raw);
          if (!path) continue;
          activity.bashCandidates.push({ path, startedAt: callAt, endedAt: callEnd });
          if (++found >= MAX_BASH_CANDIDATES_PER_CALL) break;
        }
      }
    }
  }
}

function attachedFolderOf(path: string, folders: readonly string[]): string | null {
  const id = pathId(path);
  return folders.find((folder) => id.startsWith(`${pathId(folder)}/`)) ?? null;
}

async function statOrNull(absPath: string) {
  try {
    return await stat(absPath);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") return null;
    throw error;
  }
}

/** `path` under the projects root, or null when it is, or resolves through a link to, somewhere outside it. */
function insideRoot(projectsRoot: string, path: string): string | null {
  try {
    return resolveSafeChildPath(projectsRoot, path);
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}

async function statInside(projectsRoot: string, path: string) {
  const absPath = insideRoot(projectsRoot, path);
  return absPath ? await statOrNull(absPath) : null;
}

async function readDirOrEmpty(absDir: string) {
  try {
    return await readdir(absDir, { withFileTypes: true });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") return [];
    throw error;
  }
}

const MAX_WALK_FILES = 50_000;

async function countFiles(absDir: string): Promise<number> {
  let count = 0;
  const stack = [absDir];
  while (stack.length && count < MAX_WALK_FILES) {
    const dir = stack.pop() as string;
    for (const entry of await readDirOrEmpty(dir)) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
      else if (entry.isFile()) count += 1;
    }
  }
  return count;
}

const basename = (path: string) => path.split("/").at(-1) ?? path;

/**
 * A folder can arrive as a file attachment: on Windows the composer's `@` search returns
 * `name\` for a folder, which is sent as a file. Whatever is a folder on disk is one here.
 */
export async function settleAttachmentKinds(activity: SessionActivity, projectsRoot: string): Promise<void> {
  for (const attachment of activity.attachments.values()) {
    if (attachment.kind !== "file") continue;
    if ((await statInside(projectsRoot, attachment.path))?.isDirectory()) attachment.kind = "folder";
  }
}

/**
 * The chat's entries, newest first. Files this chat no longer has on disk are dropped; a
 * file inside an attached folder is counted on the folder's row, not listed on its own.
 */
export async function buildSessionFileEntries(
  activity: SessionActivity,
  projectsRoot: string,
): Promise<SessionFileEntry[]> {
  const folders = [...activity.attachments.values()].filter((item) => item.kind === "folder").map((item) => item.path);
  const entries: SessionFileEntry[] = [];
  const listed = new Set<string>();
  const folderStats = new Map(folders.map((folder) => [folder, { read: 0, changed: 0, protected: false, lastUsedAt: 0 }]));

  for (const item of activity.paths.values()) {
    const folder = attachedFolderOf(item.path, folders);
    if (!folder) continue;
    const stats = folderStats.get(folder);
    if (!stats) continue;
    if (item.read) stats.read += 1;
    if (item.changed) stats.changed += 1;
    stats.lastUsedAt = Math.max(stats.lastUsedAt, item.lastUsedAt);
  }

  for (const [id, attachment] of activity.attachments) {
    const path = attachment.path;
    // A selected workspace file is listed with the files the chat used, below.
    if (attachment.kind === "file" && (!isUploadCopy(activity, path) || attachedFolderOf(path, folders))) continue;
    // A link that leads out of the workspace is not listed, and a folder is counted only inside it.
    const info = await statInside(projectsRoot, path);
    if (!info || (attachment.kind === "folder" ? !info.isDirectory() : !info.isFile())) continue;
    const own = activity.paths.get(id);
    const stats = folderStats.get(path);
    listed.add(id);
    entries.push({
      path,
      name: basename(path),
      kind: attachment.kind,
      origin: isUploadCopy(activity, path) ? "attached" : "workspace",
      changed: attachment.kind === "folder" ? (stats?.changed ?? 0) > 0 : Boolean(own?.changed),
      read: attachment.kind === "folder" ? (stats?.read ?? 0) > 0 : Boolean(own?.read),
      protected: Boolean(own?.protected),
      lastUsedAt: Math.max(attachment.lastUsedAt, own?.lastUsedAt ?? 0, stats?.lastUsedAt ?? 0),
      ...(attachment.kind === "folder"
        ? {
            folder: {
              fileCount: await countFiles(join(projectsRoot, path)),
              readCount: stats?.read ?? 0,
              changedCount: stats?.changed ?? 0,
            },
          }
        : {}),
    });
  }

  // Named by the command and last written while it ran: made by that call, not just read.
  // A later write by anything else moves the time past the call and drops the file.
  const madeByBash = new Map<string, BashCandidate>();
  for (const candidate of activity.bashCandidates) {
    const id = pathId(candidate.path);
    if (madeByBash.has(id) || activity.deleted.has(id) || attachedFolderOf(candidate.path, folders)) continue;
    const info = await statInside(projectsRoot, candidate.path);
    if (!info?.isFile() || info.mtimeMs < candidate.startedAt - 2_000 || info.mtimeMs > candidate.endedAt + 2_000) continue;
    madeByBash.set(id, candidate);
  }

  for (const [id, item] of activity.paths) {
    const path = item.path;
    if (listed.has(id) || attachedFolderOf(path, folders)) continue;
    const info = await statInside(projectsRoot, path);
    if (!info?.isFile()) continue;
    listed.add(id);
    // A file a bash call made before the chat first used it stays generated.
    const made = madeByBash.get(id);
    const bashMade = Boolean(made && made.startedAt <= item.firstAt);
    entries.push({
      path,
      name: basename(path),
      kind: "file",
      origin: item.firstAction === "write" || bashMade ? "generated" : "workspace",
      changed: item.changed || bashMade,
      read: item.read,
      protected: item.protected,
      lastUsedAt: item.lastUsedAt,
    });
  }

  for (const [id, candidate] of madeByBash) {
    if (listed.has(id)) continue;
    listed.add(id);
    entries.push({
      path: candidate.path,
      name: basename(candidate.path),
      kind: "file",
      origin: "generated",
      changed: true,
      read: false,
      protected: false,
      lastUsedAt: candidate.startedAt,
    });
  }

  return entries.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

/** An attached folder, or a folder inside one, that this chat may open. */
export function resolveOpenableFolder(activity: SessionActivity, folderPath: string): string | null {
  // Relative only, with no `.`, `..` or hidden segment that could leave the attached folder.
  const folder = toWorkspaceRelative(folderPath, []);
  if (!folder) return null;
  const wanted = pathId(folder);
  for (const [id, attachment] of activity.attachments) {
    if (attachment.kind !== "folder") continue;
    if (wanted === id || wanted.startsWith(`${id}/`)) return folder;
  }
  return null;
}

const MAX_FOLDER_ENTRIES = 5_000;
const MAX_SEARCH_RESULTS = 500;

/**
 * Lists one openable folder. With no query and the `all` filter: its direct children,
 * subfolders first. Otherwise: matching files anywhere below it, by name or path, as the panel matches its rows.
 */
export async function listSessionFolder(
  activity: SessionActivity,
  projectsRoot: string,
  folderPath: string,
  options: { q?: string; filter?: SessionFolderFilter } = {},
): Promise<SessionFolderResponse> {
  const folder = normalizeSlashes(folderPath);
  const prefix = `${pathId(folder)}/`;
  const q = (options.q ?? "").trim().toLowerCase();
  const filter = options.filter ?? "all";
  const flags = (path: string, kind: "file" | "folder") => {
    if (kind === "file") {
      const item = activity.paths.get(pathId(path));
      return { changed: Boolean(item?.changed), read: Boolean(item?.read), protected: Boolean(item?.protected) };
    }
    const below = `${pathId(path)}/`;
    let changed = false;
    let read = false;
    for (const [candidate, item] of activity.paths) {
      if (!candidate.startsWith(below)) continue;
      changed ||= item.changed;
      read ||= item.read;
      if (changed && read) break;
    }
    return { changed, read, protected: false };
  };
  const entry = async (path: string, kind: "file" | "folder"): Promise<SessionFolderEntry> => ({
    path,
    name: basename(path),
    kind,
    ...flags(path, kind),
    ...(kind === "folder" ? { fileCount: await countFiles(join(projectsRoot, path)) } : {}),
  });

  if (filter !== "all") {
    const matches: SessionFolderEntry[] = [];
    for (const [id, item] of activity.paths) {
      const path = item.path;
      if (!id.startsWith(prefix)) continue;
      if (filter === "changed" ? !item.changed : !item.read) continue;
      if (q && !path.slice(folder.length + 1).toLowerCase().includes(q)) continue;
      if (!(await statInside(projectsRoot, path))?.isFile()) continue;
      matches.push(await entry(path, "file"));
    }
    matches.sort((a, b) => a.path.localeCompare(b.path));
    return { path: folder, entries: matches.slice(0, MAX_FOLDER_ENTRIES), truncated: matches.length > MAX_FOLDER_ENTRIES };
  }

  if (q) {
    const matches: SessionFolderEntry[] = [];
    const stack = [folder];
    let truncated = false;
    while (stack.length && !truncated) {
      const dir = stack.pop() as string;
      for (const item of await readDirOrEmpty(join(projectsRoot, dir))) {
        if (item.name.startsWith(".")) continue;
        const path = `${dir}/${item.name}`;
        if (item.isDirectory()) stack.push(path);
        else if (item.isFile() && path.slice(folder.length + 1).toLowerCase().includes(q)) {
          if (matches.length >= MAX_SEARCH_RESULTS) {
            truncated = true;
            break;
          }
          matches.push(await entry(path, "file"));
        }
      }
    }
    matches.sort((a, b) => a.path.localeCompare(b.path));
    return { path: folder, entries: matches, truncated };
  }

  const children = (await readDirOrEmpty(join(projectsRoot, folder))).filter(
    (item) => !item.name.startsWith(".") && (item.isDirectory() || item.isFile()),
  );
  const entries = (await Promise.all(children.map((item) => entry(`${folder}/${item.name}`, item.isDirectory() ? "folder" : "file"))))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
  return { path: folder, entries: entries.slice(0, MAX_FOLDER_ENTRIES), truncated: entries.length > MAX_FOLDER_ENTRIES };
}
