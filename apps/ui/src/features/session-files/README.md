# session-files

The per-chat Files panel (#3904): a header **Files** button with a count, and a docked column that
narrows the chat and lists the chat's files in three groups: Generated, Attached, Workspace files.

- **Owner:** session UI.
- **Contract:** `@different-ai/openwork-contracts/session-files` (`SessionFilesResponse`,
  `SessionFolderResponse`), served by `sandbox/server/src/session-files-routes.ts`.
- **Allowed dependencies:** `~/shared/platform/transport` (the openwork-server client), `~/i18n`,
  `~/app/components` UI primitives (`Tooltip`, `ConfirmModal`), `lucide-solid`,
  `@tanstack/solid-virtual`. No OpenCode, LLMRouter, or status-endpoint imports.
- **Mount:** `apps/ui/src/app/pages/session.tsx`; selection and delete wiring lives in
  `session.files-panel.ts`.
- **Folder drill-in:** opening an attached folder lists its workspace copy in place
  (`session-files-folder-view.tsx`): breadcrumb, folder-scoped search, All / Changed / Read filters.
- **Counts:** Changed / Read come from the chat's file tool calls (write, edit, apply_patch, read),
  not a snapshot diff.
- **Tests:** `bun test src/features/session-files` (from `apps/ui`).
