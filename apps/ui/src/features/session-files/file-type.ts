export type FileTypeId =
  | "doc"
  | "sheet"
  | "csv"
  | "slides"
  | "pdf"
  | "image"
  | "code"
  | "data"
  | "web"
  | "text"
  | "file"
  | "folder";

type FileTypeStyle = {
  /** Chip label key under `session_files.type_*`. */
  labelKey: `session_files.type_${FileTypeId}`;
  iconClass: string;
  chipClass: string;
};

export const FILE_TYPE_STYLES: Record<FileTypeId, FileTypeStyle> = {
  doc: { labelKey: "session_files.type_doc", iconClass: "text-dls-info-text", chipClass: "bg-dls-status-info-bg text-dls-status-info-text" },
  sheet: { labelKey: "session_files.type_sheet", iconClass: "text-dls-success-text", chipClass: "bg-dls-status-success-bg text-dls-status-success-text" },
  csv: { labelKey: "session_files.type_csv", iconClass: "text-dls-success-text", chipClass: "bg-dls-status-success-bg text-dls-status-success-text" },
  slides: { labelKey: "session_files.type_slides", iconClass: "text-dls-warning-text", chipClass: "bg-dls-status-warning-bg text-dls-status-warning-text" },
  pdf: { labelKey: "session_files.type_pdf", iconClass: "text-dls-danger-text", chipClass: "bg-dls-status-danger-bg text-dls-status-danger-text" },
  image: { labelKey: "session_files.type_image", iconClass: "text-dls-secondary-accent-text", chipClass: "bg-dls-secondary-accent-bg text-dls-secondary-accent-text" },
  code: { labelKey: "session_files.type_code", iconClass: "text-dls-file-code-text", chipClass: "bg-dls-file-code-bg text-dls-file-code-text" },
  data: { labelKey: "session_files.type_data", iconClass: "text-dls-file-data-text", chipClass: "bg-dls-file-data-bg text-dls-file-data-text" },
  web: { labelKey: "session_files.type_web", iconClass: "text-dls-file-web-text", chipClass: "bg-dls-file-web-bg text-dls-file-web-text" },
  text: { labelKey: "session_files.type_text", iconClass: "text-dls-text", chipClass: "bg-dls-status-neutral-bg text-dls-text" },
  file: { labelKey: "session_files.type_file", iconClass: "text-dls-file-generic-text", chipClass: "bg-dls-file-generic-bg text-dls-file-generic-text" },
  folder: { labelKey: "session_files.type_folder", iconClass: "text-dls-warm-accent", chipClass: "bg-dls-status-warning-bg text-dls-status-warning-text" },
};

const EXTENSIONS: Array<[FileTypeId, readonly string[]]> = [
  ["doc", ["doc", "docx", "odt", "rtf", "md", "mdx", "markdown"]],
  ["sheet", ["xls", "xlsx", "xlsm", "ods"]],
  ["csv", ["csv", "tsv"]],
  ["slides", ["ppt", "pptx", "odp", "key"]],
  ["pdf", ["pdf"]],
  ["text", ["txt", "text", "log"]],
  ["image", ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tif", "tiff"]],
  ["web", ["html", "htm"]],
  ["data", ["json", "jsonl", "xml", "yaml", "yml", "toml", "parquet", "sqlite", "db"]],
  ["code", ["py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "sh", "ps1", "bat", "r", "sql", "java", "c", "cpp", "h", "cs", "go", "rs", "rb", "php", "ipynb", "css"]],
];

const BY_EXTENSION = new Map(EXTENSIONS.flatMap(([type, list]) => list.map((ext) => [ext, type] as const)));

export function fileTypeOf(name: string, kind: "file" | "folder"): FileTypeId {
  if (kind === "folder") return "folder";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return BY_EXTENSION.get(ext) ?? "file";
}

/** Documents, sheets, slides, charts and scripts: what a user asked for, above bulk outputs. */
const DELIVERABLE_TYPES = new Set<FileTypeId>(["doc", "sheet", "slides", "pdf", "image", "code", "web"]);

export function isDeliverable(type: FileTypeId): boolean {
  return DELIVERABLE_TYPES.has(type);
}
