import { z } from "zod";

/**
 * The files one chat made, was handed, or used. Built by the workspace server from the
 * chat's own history (tool calls and attachment annotations), so it survives a restart
 * and is never capped at the last run. Paths are relative to the workspace root, with
 * forward slashes.
 */

/** Where a file came from, relative to this chat. */
export const SessionFileOriginSchema = z.enum(["generated", "attached", "workspace"]);

export const SessionFileKindSchema = z.enum(["file", "folder"]);

/** What this chat's file tools did inside an attached folder. Counts files, not calls. */
export const SessionFolderActivitySchema = z
  .object({
    fileCount: z.number().int().nonnegative(),
    readCount: z.number().int().nonnegative(),
    changedCount: z.number().int().nonnegative(),
  })
  .strict();

export const SessionFileEntrySchema = z
  .object({
    path: z.string().min(1),
    name: z.string().min(1),
    kind: SessionFileKindSchema,
    origin: SessionFileOriginSchema,
    /** Written or edited by a file tool in this chat. */
    changed: z.boolean(),
    /** Read by a file tool in this chat. */
    read: z.boolean(),
    /** File protection masked this file in this chat. Its masked copy is not listed. */
    protected: z.boolean(),
    /** When this chat last touched it, in ms since the epoch. */
    lastUsedAt: z.number().int().nonnegative(),
    /** Present only for an attached folder. */
    folder: SessionFolderActivitySchema.optional(),
  })
  .strict();

export const SessionFilesResponseSchema = z
  .object({
    sessionId: z.string().min(1),
    items: z.array(SessionFileEntrySchema),
    /** Badge count: each file once, an attached folder once. */
    total: z.number().int().nonnegative(),
  })
  .strict();

export const SessionFolderFilterSchema = z.enum(["all", "changed", "read"]);

export const SessionFolderEntrySchema = z
  .object({
    path: z.string().min(1),
    name: z.string().min(1),
    kind: SessionFileKindSchema,
    changed: z.boolean(),
    read: z.boolean(),
    /** File protection masked this file in this chat. */
    protected: z.boolean(),
    /** Files below a subfolder, for the selection limit. Present only for a folder. */
    fileCount: z.number().int().nonnegative().optional(),
  })
  .strict();

/**
 * One attached folder, opened in the panel. Without a query or filter it lists the
 * folder's direct children, subfolders first. With `q` or a `changed`/`read` filter it
 * lists matching files anywhere below the folder.
 */
export const SessionFolderResponseSchema = z
  .object({
    path: z.string().min(1),
    entries: z.array(SessionFolderEntrySchema),
    /** More entries matched than the server returns. */
    truncated: z.boolean(),
  })
  .strict();

export type SessionFileOrigin = z.infer<typeof SessionFileOriginSchema>;
export type SessionFileKind = z.infer<typeof SessionFileKindSchema>;
export type SessionFolderActivity = z.infer<typeof SessionFolderActivitySchema>;
export type SessionFileEntry = z.infer<typeof SessionFileEntrySchema>;
export type SessionFilesResponse = z.infer<typeof SessionFilesResponseSchema>;
export type SessionFolderFilter = z.infer<typeof SessionFolderFilterSchema>;
export type SessionFolderEntry = z.infer<typeof SessionFolderEntrySchema>;
export type SessionFolderResponse = z.infer<typeof SessionFolderResponseSchema>;
