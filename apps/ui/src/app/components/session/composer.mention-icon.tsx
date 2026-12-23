import { createRoot } from "solid-js";
import { ATTACHMENT_KIND_ICON, attachmentKind, attachmentKindLabel } from "./attachment-type";
import { FOLDER_MIME } from "./message-attachments";

/** The chat chip's type icon as a detached element, for chips built outside JSX. */
export const fileMentionIcon = (filename: string, isFolder = false): Node | null => {
  const Icon = ATTACHMENT_KIND_ICON[attachmentKind(filename, isFolder ? FOLDER_MIME : "")];
  // The icon is static, so its owner can be disposed as soon as the element exists.
  const element: unknown = createRoot((dispose) => {
    const node = <Icon size={12} class="shrink-0 text-dls-secondary" />;
    dispose();
    return node;
  });
  return element instanceof Node ? element : null;
};

/** The chat chip's friendly type label ("Markdown", "Word document", …). */
export const fileMentionTypeLabel = (filename: string, isFolder = false) =>
  attachmentKindLabel(attachmentKind(filename, isFolder ? FOLDER_MIME : ""));
