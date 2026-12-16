import { For, Show, type Component, type JSX } from "solid-js";
import {
  File,
  FileCode,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType,
  Folder,
  FolderOpen,
  Globe,
  Presentation,
  Trash2,
} from "lucide-solid";
import { t } from "../../i18n";
import { Tooltip } from "~/shared/ui/tooltip";
import { FILE_TYPE_STYLES, type FileTypeId } from "./file-type";
import { highlightParts } from "./session-files-model";

const ICONS: Record<FileTypeId, Component<{ size?: number; class?: string }>> = {
  doc: FileText,
  sheet: FileSpreadsheet,
  csv: FileSpreadsheet,
  slides: Presentation,
  pdf: FileText,
  image: FileImage,
  code: FileCode,
  data: FileJson,
  web: Globe,
  text: FileType,
  file: File,
  folder: Folder,
};

export type FileRowItem = {
  path: string;
  name: string;
  kind: "file" | "folder";
  type: FileTypeId;
  folderPath: string;
  changed: boolean;
  protected: boolean;
  /** Attached folder: what the chat did inside it. */
  folder?: { readCount: number; changedCount: number };
  /** Attached folders are copies under inbox/. */
  isCopy?: boolean;
};

export type FileRowProps = {
  item: FileRowItem;
  query: string;
  /** Show the folder under the name (search results). */
  showFolder: boolean;
  selected: boolean;
  canSelect: boolean;
  canOpenInObsidian: boolean;
  deleting: boolean;
  onOpen: () => void;
  onToggleSelect: () => void;
  onOpenInObsidian: () => void;
  onReveal: () => void;
  onDelete: () => void;
};

export const fill = (key: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, () => String(value)), t(key));

/** Keeps a control's own activation from also opening the row; other keys reach the panel. */
const stopActivation = (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
};

function ActionButton(props: { label: string; danger?: boolean; onClick: () => void; children: JSX.Element }) {
  return (
    <Tooltip content={props.label} placement="top" maxWidthClass="max-w-[180px]">
      <button
        type="button"
        class={`flex h-6 w-6 items-center justify-center rounded-compact text-dls-secondary transition-colors ${
          props.danger ? "hover:bg-dls-danger-bg hover:text-dls-danger-text" : "hover:bg-dls-hover hover:text-dls-text"
        }`}
        aria-label={props.label}
        onClick={(event) => {
          event.stopPropagation();
          props.onClick();
        }}
        onKeyDown={stopActivation}
      >
        {props.children}
      </button>
    </Tooltip>
  );
}

export function FileRow(props: FileRowProps) {
  const style = () => FILE_TYPE_STYLES[props.item.type];
  const Icon = () => {
    const Glyph = ICONS[props.item.type];
    return <Glyph size={14} class={`shrink-0 ${style().iconClass}`} />;
  };

  return (
    <div
      data-file-row
      data-path={props.item.path}
      role="button"
      tabindex="0"
      aria-label={props.item.name}
      title={props.item.path}
      class={`group/row flex min-h-8 items-center gap-2 rounded-control px-2 py-1 text-left outline-none transition-colors hover:bg-dls-hover focus-visible:bg-dls-hover focus-visible:ring-1 focus-visible:ring-dls-accent ${
        props.deleting ? "opacity-40" : ""
      }`}
      onClick={() => props.onOpen()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          props.onOpen();
        }
      }}
    >
      <Show when={props.canSelect}>
        <input
          type="checkbox"
          checked={props.selected}
          class={`h-3 w-3 shrink-0 cursor-pointer accent-dls-accent transition-opacity ${
            props.selected ? "opacity-100" : "opacity-0 focus:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
          }`}
          aria-label={fill("session_files.select_for_message", { name: props.item.name })}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={stopActivation}
          onChange={() => props.onToggleSelect()}
        />
      </Show>
      <Icon />
      <div class="min-w-0 flex-1">
        <div class="truncate text-body text-dls-text">
          <For each={highlightParts(props.item.name, props.query)}>
            {(part) => (part.match ? <mark class="rounded-compact bg-dls-selection-soft-bg text-dls-text">{part.text}</mark> : part.text)}
          </For>
        </div>
        <Show when={props.showFolder && props.item.folderPath}>
          <div class="truncate text-tiny text-dls-secondary">{props.item.folderPath}</div>
        </Show>
        <Show when={props.item.folder}>
          {(activity) => (
            <div class="truncate text-tiny text-dls-secondary">
              {[
                props.item.isCopy ? t("session_files.folder_copy") : "",
                activity().readCount ? fill("session_files.folder_read", { count: activity().readCount.toLocaleString() }) : "",
                activity().changedCount ? fill("session_files.folder_changed", { count: activity().changedCount.toLocaleString() }) : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
          )}
        </Show>
      </div>
      <Show when={props.item.protected}>
        <span class="shrink-0 rounded-pill bg-dls-status-success-bg px-1.5 py-0.5 text-tiny font-medium text-dls-status-success-text">
          {t("session_files.pill_protected")}
        </span>
      </Show>
      <Show when={!props.item.protected && props.item.changed && props.item.kind === "file"}>
        <span class="shrink-0 rounded-pill bg-dls-status-info-bg px-1.5 py-0.5 text-tiny font-medium text-dls-status-info-text">
          {t("session_files.pill_changed")}
        </span>
      </Show>
      <span
        class={`shrink-0 rounded-compact px-1.5 py-0.5 text-tiny font-medium group-hover/row:hidden group-focus-within/row:hidden ${style().chipClass}`}
      >
        {t(style().labelKey)}
      </span>
      <div class="hidden shrink-0 items-center gap-0.5 group-hover/row:flex group-focus-within/row:flex">
        <Show when={props.canOpenInObsidian}>
          <ActionButton label={t("session_files.action_obsidian")} onClick={() => props.onOpenInObsidian()}>
            <img src="/mcp-logos/obsidian.svg" alt="" class="h-3.5 w-3.5" />
          </ActionButton>
        </Show>
        <ActionButton label={t("session_files.action_reveal")} onClick={() => props.onReveal()}>
          <FolderOpen size={13} />
        </ActionButton>
        <ActionButton label={t("session_files.action_delete")} danger onClick={() => props.onDelete()}>
          <Trash2 size={13} />
        </ActionButton>
      </div>
    </div>
  );
}
