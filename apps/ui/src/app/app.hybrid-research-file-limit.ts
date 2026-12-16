/**
 * The files a turn carries beyond the Files panel selection, for the
 * `hybrid-deep-research` file cap: `@` mentions, paperclip uploads and
 * selections carried over from an earlier clarifying turn. Each is reduced to
 * a workspace-relative key so the same file named two ways counts once.
 */
import type { ComposerDraft, ComposerPart } from "~/shared/types/composer";
import { SELECTED_FILE_SPAN, SELECTED_FOLDER_SPAN } from "./app.prompt-parts";

// Only a root or the `/workspace/` link is a transport prefix; `inbox/` or `projects/` below it is a real folder.
// Several roots: Files annotations use the host root, `@` file parts the SDK directory.
export const workspaceFileKey = (path: string, roots: string | readonly string[] = "") => {
  const key = path.trim().replace(/\\/g, "/").replace(/^\.\/+/, "");
  const bases = (typeof roots === "string" ? [roots] : roots).map((root) =>
    root.trim().replace(/\\/g, "/").replace(/\/+$/, ""),
  );
  // Longest first, so a root nested in another is stripped whole.
  for (const prefix of [...bases, "/workspace"].sort((a, b) => b.length - a.length)) {
    if (prefix && key.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)) {
      return key.slice(prefix.length + 1);
    }
  }
  return key;
};

/** Files and folders (ending in `/`) named by `@` mentions and `[Selected file/folder: …]` annotations in `parts`. */
export const turnFileKeys = (
  parts: readonly ComposerPart[],
  roots: string | readonly string[] = "",
): string[] =>
  parts
    .flatMap((part) => {
      if (part.type === "file") return [workspaceFileKey(part.path, roots)];
      if (part.type !== "text") return [];
      const text = part.text.replace(/\u00a0/g, " ");
      return [
        ...Array.from(text.matchAll(SELECTED_FILE_SPAN), (match) => workspaceFileKey(match[1], roots)),
        ...Array.from(text.matchAll(SELECTED_FOLDER_SPAN), (match) => {
          const folder = workspaceFileKey(match[1], roots).replace(/\/+$/, "");
          return folder ? `${folder}/` : "";
        }),
      ];
    })
    .filter(Boolean);

/** A draft not yet sent: its mentions, plus each attachment as a file of its own. */
export const draftFileKeys = (draft: ComposerDraft, root = ""): string[] => [
  ...turnFileKeys(draft.parts, root),
  ...draft.attachments.map((attachment) => `upload:${attachment.id}`),
];

/** `selection` (Files panel keys, `projects/<path>`) plus `turnFiles` as keys of the same form, each once. */
export const withTurnFileKeys = (
  selection: readonly string[],
  turnFiles: readonly string[],
): string[] => [
  ...new Set([
    ...selection,
    ...turnFiles.map((key) => (key.startsWith("upload:") ? key : `projects/${key}`)),
  ]),
];
