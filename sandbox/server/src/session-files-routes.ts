/**
 * The Files panel's per-chat file list and attached-folder listing
 * (`shared/contracts/src/session-files.ts`).
 *
 * Kept out of server.ts, which is past the file-size limit; the plumbing arrives as `deps`
 * for the reason github-routes.ts gives.
 */

import type { SessionFilesResponse, SessionFolderFilter } from "@different-ai/openwork-contracts/session-files";

import { readAuditEntries } from "./audit.js";
import { ApiError } from "./errors.js";
import { resolveSafeChildPath } from "./safe-path.js";
import type { AuthMode, Route } from "./server.js";
import {
  buildSessionFileEntries,
  childSessionIds,
  collectSessionActivity,
  createSessionActivity,
  inTimeOrder,
  listSessionFolder,
  resolveOpenableFolder,
  settleAttachmentKinds,
  toWorkspaceRelative,
  type SessionActivity,
  type SessionMessage,
} from "./session-files.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";

export interface SessionFilesRouteDeps {
  addRoute: (routes: Route[], method: string, path: string, auth: AuthMode, handler: Route["handler"]) => void;
  jsonResponse: (data: unknown, status?: number) => Response;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  resolveProjectsRoot: (workspacePath: string) => string;
  fetchSessionMessages: (workspace: WorkspaceInfo, sessionId: string) => Promise<SessionMessage[]>;
}

/** Subagents can dispatch subagents; this bounds the walk over a chat's session tree. */
const MAX_SESSIONS_PER_CHAT = 64;
const ACTIVITY_TTL_MS = 3_000;
const SANDBOX_ROOT = "/workspace";
const FOLDER_FILTERS = new Set<SessionFolderFilter>(["all", "changed", "read"]);
const UPLOAD_AUDIT_ACTION = "workspace.inbox.upload";

export function registerSessionFilesRoutes(routes: Route[], config: ServerConfig, deps: SessionFilesRouteDeps): void {
  const { addRoute, jsonResponse, resolveWorkspace, resolveProjectsRoot, fetchSessionMessages } = deps;
  // The folder view and its search ask again within seconds; one history walk serves them.
  // The file list always walks afresh, so a reload after a run never sees the run's start.
  const cache = new Map<string, { at: number; activity: SessionActivity }>();

  const loadActivity = async (workspace: WorkspaceInfo, sessionId: string, fresh = false): Promise<SessionActivity> => {
    const key = `${workspace.id}:${sessionId}`;
    const hit = cache.get(key);
    if (!fresh && hit && Date.now() - hit.at < ACTIVITY_TTL_MS) return hit.activity;

    const roots = [SANDBOX_ROOT, resolveProjectsRoot(workspace.path), workspace.path];
    const activity = createSessionActivity();
    const histories: SessionMessage[][] = [];
    const seen = new Set<string>();
    const queue = [sessionId];
    while (queue.length && seen.size < MAX_SESSIONS_PER_CHAT) {
      const next = queue.shift() as string;
      if (seen.has(next)) continue;
      seen.add(next);
      const messages = await fetchSessionMessages(workspace, next);
      histories.push(messages);
      queue.push(...childSessionIds(messages));
    }
    // Uploads are written by the inbox route, which records each one in the audit log.
    for (const entry of await readAuditEntries(workspace.path, workspace.id, Number.POSITIVE_INFINITY)) {
      if (entry.action !== UPLOAD_AUDIT_ACTION) continue;
      const path = toWorkspaceRelative(entry.target, roots);
      if (path) activity.uploaded.add(path.toLowerCase());
    }
    collectSessionActivity(inTimeOrder(histories), roots, activity);
    await settleAttachmentKinds(activity, resolveProjectsRoot(workspace.path));

    for (const [entryKey, entry] of cache) {
      if (Date.now() - entry.at >= ACTIVITY_TTL_MS) cache.delete(entryKey);
    }
    cache.set(key, { at: Date.now(), activity });
    return activity;
  };

  const sessionIdParam = (raw: string | undefined) => {
    const sessionId = (raw ?? "").trim();
    if (!sessionId) throw new ApiError(400, "session_required", "sessionId is required");
    return sessionId;
  };

  addRoute(routes, "GET", "/workspace/:id/sessions/:sessionId/files", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = sessionIdParam(ctx.params.sessionId);
    const activity = await loadActivity(workspace, sessionId, true);
    const items = await buildSessionFileEntries(activity, resolveProjectsRoot(workspace.path));
    const body: SessionFilesResponse = { sessionId, items, total: items.length };
    return jsonResponse(body);
  });

  addRoute(routes, "GET", "/workspace/:id/sessions/:sessionId/files/folder", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = sessionIdParam(ctx.params.sessionId);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const filterParam = (ctx.url.searchParams.get("filter") ?? "all").trim() as SessionFolderFilter;
    if (!FOLDER_FILTERS.has(filterParam)) {
      throw new ApiError(400, "invalid_filter", "filter must be all, changed or read");
    }
    const activity = await loadActivity(workspace, sessionId);
    const folder = requested ? resolveOpenableFolder(activity, requested) : null;
    if (!folder) {
      throw new ApiError(404, "folder_not_attached", "This chat has no attached folder at that path");
    }
    const projectsRoot = resolveProjectsRoot(workspace.path);
    // Refuses a folder that is, or resolves through a link to, somewhere outside the workspace.
    resolveSafeChildPath(projectsRoot, folder);
    const listing = await listSessionFolder(activity, projectsRoot, folder, {
      q: ctx.url.searchParams.get("q") ?? undefined,
      filter: filterParam,
    });
    return jsonResponse(listing);
  });
}
