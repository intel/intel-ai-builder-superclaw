import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "tga", "pbm", "pgm", "ppm"] as const;
const IMAGE_EXT_PATTERN = IMAGE_EXTENSIONS.join("|");
const IMAGE_SUFFIX_RE = new RegExp(String.raw`\.(?:${IMAGE_EXT_PATTERN})$`, "i");
const IMAGE_COMMAND_RE = new RegExp(String.raw`\.(?:${IMAGE_EXT_PATTERN})\b`, "i");
// In mixed requests, the first matching extension supplies the approval notice.
export const COORDINATOR_PROTECTED_EXTENSIONS = ["pdf", "pptx", "log", "json", "xml", "yaml", "yml"] as const;
export type CoordinatorProtectedExtension = typeof COORDINATOR_PROTECTED_EXTENSIONS[number];
export const PROTECTED_EXTS: ReadonlySet<string> = new Set([
  "csv", "xlsx", "xls", "parquet", "txt", "md", "html", "htm", "docx",
  ...COORDINATOR_PROTECTED_EXTENSIONS, ...IMAGE_EXTENSIONS,
]);
const COORDINATOR_PROTECTED_SUFFIX_RE = new RegExp(String.raw`\.(?:${COORDINATOR_PROTECTED_EXTENSIONS.join("|")})$`, "i");
const WINDOWS_ABSOLUTE_PATH_RE = /^[A-Za-z]:[\\/]/;
const MASKED_OUTPUT_PATH_RE = /data_protection_workspace[\/\\]masked_datasets[\/\\]/i;
const MASKED_OUTPUT_BASENAME_RE = /_masked\.[A-Za-z0-9]+$/i;
const OUTPUT_RESTORED_PATHS_KEY = "__sc_output_restored_paths";
const OUTPUT_RESTORED_PATH_TTL_MS = 30 * 60 * 1000;
const MODE_PATH = "/llm-router/v1/data-protection/mode";
const MODE_FETCH_TIMEOUT_MS = 1_500;
const FILE_COORDINATORS = new Set(["superclaw-default", "build"]);
export function coordinatorSearchNeedsProtectedFilter(agent: string): boolean {
  // The local-model alias can route to a remote Edge backend.
  return FILE_COORDINATORS.has(agent);
}
const BASH_PROTECTED_EXT_RE =
  new RegExp(String.raw`(?:\b[A-Za-z]:(?=[\\/]))?[\w./\\~-]*\.(?:${[...PROTECTED_EXTS].join("|")})\b`, "gi");
const FALLBACK_EXT_PATTERN = `${IMAGE_EXT_PATTERN}|pptx|log`;
const BASH_FALLBACK_PATH_RE =
  new RegExp(String.raw`"([^"\r\n]*\.(?:${FALLBACK_EXT_PATTERN}))"|'([^'\r\n]*\.(?:${FALLBACK_EXT_PATTERN}))'|((?:\b[A-Za-z]:(?=[\\/]))?[\w./\\~-]*\.(?:${FALLBACK_EXT_PATTERN})\b)`, "gi");
const BASH_STANDALONE_METADATA_RE =
  /^[ \t]*(?:ls|dir|stat)(?:[ \t]+(?:"(?:[^"`$\\\r\n]|\\[^"`$\r\n])*"|'[^'\r\n]*'|[^\s"'`$&|;<>()]+))*[ \t]*$/i;

export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
}

export function omitTranscriptSourcePaths(request: string, paths: readonly (string | null)[]): string {
  const sources = paths.filter((path): path is string => !!path && (IMAGE_SUFFIX_RE.test(path) || isProtectedPptxPath(path)));
  if (!sources.length) return request;
  // The approval guard appends this source inventory for the protected child, not for Build.
  let text = request.replace(/\r?\n[ \t]*PROTECTED_FILE_PATHS(?:[ \t]*\(\d+\))?[ \t]*:(?:\r?\n[ \t]*-[^\r\n]+)+\s*$/i, "").trimEnd();
  for (const path of sources) {
    const parts = path.split(/[\\/]+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = `(?:${parts.join(String.raw`[\\/]+`)}|(?<![\\w.-])${parts.at(-1)})`;
    text = text.replace(new RegExp(`${pattern}(?![\\w/\\\\-])`, /^[A-Za-z]:[\\/]/.test(path) ? "gi" : "g"), isProtectedPptxPath(path) ? "the masked presentation transcript" : "the masked image transcript");
  }
  return text;
}

export function isImageSourceAccess(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "ocr") return true;
  if (tool === "bash" && typeof args.command === "string") {
    return IMAGE_COMMAND_RE.test(args.command);
  }
  const path = args.file_path ?? args.path ?? args.filePath;
  return (tool === "read" || tool === "grep") &&
    typeof path === "string" && isProtectedImagePath(path);
}

export function isProtectedImagePath(path: string): boolean {
  return IMAGE_SUFFIX_RE.test(path);
}

export function isProtectedPptxPath(path: string): boolean {
  return /\.pptx$/i.test(path);
}

export function isPptxSourceAccess(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "bash" && typeof args.command === "string") return /\.pptx\b/i.test(args.command);
  const path = args.file_path ?? args.path ?? args.filePath;
  return (tool === "read" || tool === "grep" || tool === "local_dr_read_pptx") &&
    typeof path === "string" && isProtectedPptxPath(path);
}

export function isProtectedLogPath(path: string): boolean {
  return /\.log$/i.test(path);
}

export function isLogSourceAccess(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "bash" && typeof args.command === "string") return /\.log\b/i.test(args.command);
  const path = args.file_path ?? args.path ?? args.filePath;
  return (tool === "read" || tool === "grep") &&
    typeof path === "string" && isProtectedLogPath(path);
}

export function canonicalWindowsPath(value: string): string {
  const normalized = value.replace(/\\/g, "/");
  const drive = normalized.slice(0, 2).toLowerCase();
  const segments: string[] = [];
  for (const segment of normalized.slice(2).split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `${drive}/${segments.join("/")}`;
}

function canonicalPath(value: string): string {
  const normalized = normalizeSlashes(value);
  return WINDOWS_ABSOLUTE_PATH_RE.test(normalized) ? canonicalWindowsPath(normalized) : normalized;
}

/** Unavailable mode information must never open the source-file gate. */
export async function protectionOff(): Promise<boolean> {
  const apiKey = process.env.LRM_API_KEY?.trim();
  const bases = [
    process.env.LRM_API_BASE_URL,
    "http://127.0.0.1:18321",
    "http://host.docker.internal:18321",
  ].filter((value): value is string => Boolean(value?.trim()));
  for (const base of bases) {
    try {
      // egress-surface: lrm_data_protection_mode
      const response = await fetch(`${base.replace(/\/$/, "")}${MODE_PATH}`, {
        signal: AbortSignal.timeout(MODE_FETCH_TIMEOUT_MS),
        ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
      });
      if (!response.ok) continue;
      const data = (await response.json()) as { applied?: unknown };
      if (typeof data.applied === "string") {
        return data.applied.trim().toLowerCase() === "none";
      }
    } catch {
      continue;
    }
  }
  return false;
}

function outputRestoreScanRoot(): string {
  const override = process.env.SC_OUTPUT_RESTORE_SCAN_ROOT?.trim();
  if (override) return override;
  const nativeRoot = process.env.OPENCODE_DIRECTORY?.trim();
  if (nativeRoot && WINDOWS_ABSOLUTE_PATH_RE.test(nativeRoot)) {
    return nativeRoot.replace(/\\/g, "/").replace(/(?<!^[A-Za-z]:)\/+$/, "");
  }
  return "/workspace";
}

function isFreshOutputRestoredPath(path: string): boolean {
  const g = globalThis as unknown as Record<string, Map<string, number> | undefined>;
  const restored = (g[OUTPUT_RESTORED_PATHS_KEY] ??= new Map<string, number>());
  const key = canonicalPath(path);
  for (const [recorded, addedAt] of restored) {
    if (canonicalPath(recorded) === key && Date.now() - addedAt < OUTPUT_RESTORED_PATH_TTL_MS) return true;
  }
  return false;
}

function isRegisteredGeneratedOutput(path: string): boolean {
  const registry = process.env.SC_GENERATED_OUTPUTS_REGISTRY?.trim() ||
    `${outputRestoreScanRoot()}/data_protection_workspace/mask_registries/.generated_outputs.json`;
  try {
    const parsed: { paths?: unknown } = JSON.parse(readFileSync(registry, "utf-8"));
    const key = canonicalPath(path);
    return Array.isArray(parsed?.paths) &&
      parsed.paths.some((p: unknown) => typeof p === "string" && canonicalPath(p) === key);
  } catch {
    return false;
  }
}

/** Provenance exceptions match the terminal guard's generated-output records. */
export function isDerivedOutputPath(filePath: string): boolean {
  if (isProtectedPptxPath(filePath)) return false;
  const normalized = filePath.replace(/\\/g, "/");
  return MASKED_OUTPUT_PATH_RE.test(normalized) ||
    (!isProtectedImagePath(normalized) && !isProtectedLogPath(normalized) && MASKED_OUTPUT_BASENAME_RE.test(normalized)) ||
    isFreshOutputRestoredPath(normalized) ||
    isRegisteredGeneratedOutput(normalized);
}

/** Keep /workspace resolution aligned with plugin 04, including /cd-bound instances. */
export function hostPath(path: string, directory: string): string | null {
  if (path.startsWith("~")) return null;
  if (/^\.{1,2}[\/\\]/.test(path)) return directory.trim() ? resolve(directory.trim(), path) : null;
  const m = /^\/workspace(?=\/|$)/.exec(path);
  if (!m) return process.platform === "win32" && path.startsWith("/") ? null : path;
  const root = normalizeSlashes(
    process.env.SUPERCLAW_PATH?.trim() || process.env.OPENCODE_DIRECTORY?.trim() || "",
  ).replace(/\/$/, "");
  if (!root || root === "/workspace") return process.platform === "win32" ? null : path;
  const dir = normalizeSlashes(directory.trim()).replace(/\/$/, "");
  const fold = (s: string) => (WINDOWS_ABSOLUTE_PATH_RE.test(root) ? s.toLowerCase() : s);
  const target = dir && fold(dir).startsWith(`${fold(root)}/`) ? `${root}${dir.slice(root.length)}` : root;
  return target + path.slice(m[0].length);
}

export function isConfirmedSourceFallback(tool: string, args: Record<string, unknown>, paths: string[], directory: string): boolean {
  const key = (path: string): string | null => {
    const mapped = hostPath(path, directory);
    if (!mapped) return null;
    const normalized = normalizeSlashes(mapped);
    return WINDOWS_ABSOLUTE_PATH_RE.test(normalized)
      ? canonicalWindowsPath(normalized).toLowerCase()
      : resolve(directory, normalized);
  };
  const approved = new Set(paths.filter((path) => tool === "local_sensitive_read" ||
    isProtectedImagePath(path) || isProtectedPptxPath(path) || isProtectedLogPath(path))
    .map(key).filter((value): value is string => value !== null));
  const matches = (path: string): boolean => {
    const value = key(path);
    return value !== null && approved.has(value);
  };
  if (tool === "bash" && typeof args.command === "string") {
    const sourcePaths = [...args.command.matchAll(BASH_FALLBACK_PATH_RE)].map((match) => match[1] ?? match[2] ?? match[3]);
    return sourcePaths.length > 0 && sourcePaths.every(matches);
  }
  const path = tool === "local_sensitive_read" ? args.source_file_path : args.file_path ?? args.path ?? args.filePath;
  return typeof path === "string" && matches(path);
}

export async function isMissingFile(path: string | null): Promise<boolean> {
  if (path === null) return false;
  try {
    const bun = (globalThis as unknown as { Bun?: { file: (path: string) => { exists: () => Promise<boolean> } } }).Bun;
    if (bun?.file) return !(await bun.file(path).exists());
  } catch {
    // An existence-check failure cannot establish that a path is a write destination.
  }
  return false;
}

function fileStamp(path: string): string | null {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function readPath(args: Record<string, unknown>): string {
  const path = args.file_path ?? args.path ?? args.filePath;
  return typeof path === "string" ? path.trim() : "";
}

function includeMayMatchProtectedFile(include: unknown): boolean {
  if (typeof include !== "string" || !include.trim()) return true;
  const pattern = include.trim();
  if (/[!\[\]{},;|\r\n]/.test(pattern)) return true;
  const extension = /\.([A-Za-z0-9]+)$/.exec(pattern)?.[1];
  return !extension || PROTECTED_EXTS.has(extension.toLowerCase());
}

function grepMayReadProtectedSource(
  args: Record<string, unknown>,
  directory: string,
  sessionID: string,
  isSelfWritten: (sessionID: string, path: string) => boolean,
  coordinatorOnly: boolean,
): boolean {
  const path = readPath(args);
  if (coordinatorOnly) {
    if (!path || isDerivedOutputPath(path) || isSelfWritten(sessionID, path)) return false;
    if (COORDINATOR_PROTECTED_SUFFIX_RE.test(path)) return true;
    const target = hostPath(path, directory);
    if (!target) return false;
    try {
      return COORDINATOR_PROTECTED_SUFFIX_RE.test(realpathSync(resolve(directory || ".", target)));
    } catch {
      return false; // The grep tool reports inaccessible paths; recursive searches filter protected files.
    }
  }
  if (!path) return true;
  if (isDerivedOutputPath(path) || isSelfWritten(sessionID, path)) return false;

  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1];
  if (extension && PROTECTED_EXTS.has(extension.toLowerCase())) return true;

  const target = hostPath(path, directory);
  if (!target) return true;
  try {
    const stats = statSync(target);
    if (stats.isFile()) return false;
    return !stats.isDirectory() || includeMayMatchProtectedFile(args.include);
  } catch {
    return true;
  }
}

type ToolCall = { sessionID: string; callID: string; tool: string };

/** Shared raw-source policy for the built-in coordinator and opted-in custom agents. */
export function createProtectedSourceAccess(directory: string, guardGrep = true) {
  const selfWritten = new Map<string, Map<string, string>>();
  const pendingWrites = new Map<string, { sessionID: string; path: string; before: string | null }>();
  const isSelfWritten = (sessionID: string, path: string): boolean => {
    const stamp = selfWritten.get(sessionID)?.get(canonicalPath(path));
    return stamp !== undefined && fileStamp(path) === stamp;
  };

  return {
    async before(input: ToolCall, args: Record<string, unknown>, pinnedLocal: boolean, coordinatorOnly = false): Promise<string | null> {
      const { sessionID, callID, tool } = input;
      const path = readPath(args);
      if ((tool === "write" || tool === "edit") && path &&
          (tool === "write" || isSelfWritten(sessionID, path))) {
        pendingWrites.set(callID, { sessionID, path, before: fileStamp(path) });
      }
      const sourceGrep = guardGrep && tool === "grep" &&
        (!pinnedLocal || coordinatorOnly || isImageSourceAccess(tool, args) ||
          isPptxSourceAccess(tool, args) || isLogSourceAccess(tool, args)) &&
        grepMayReadProtectedSource(args, directory, sessionID, isSelfWritten, coordinatorOnly);
      const coordinatorSourceAccess = coordinatorOnly && (
        (tool === "read" && COORDINATOR_PROTECTED_SUFFIX_RE.test(path)) ||
        (tool === "bash" && typeof args.command === "string" &&
          [...args.command.matchAll(BASH_PROTECTED_EXT_RE)].some((match) => COORDINATOR_PROTECTED_SUFFIX_RE.test(match[0])))
      );
      if (pinnedLocal && !isImageSourceAccess(tool, args) && !isPptxSourceAccess(tool, args) &&
          !isLogSourceAccess(tool, args) && !sourceGrep && !coordinatorSourceAccess) return null;
      let violation: string | null = null;
      if (tool === "bash" && typeof args.command === "string" && !BASH_STANDALONE_METADATA_RE.test(args.command)) {
        for (const match of args.command.matchAll(BASH_PROTECTED_EXT_RE)) {
          const hit = normalizeSlashes(match[0]);
          if (coordinatorOnly && !COORDINATOR_PROTECTED_SUFFIX_RE.test(hit)) continue;
          if (isDerivedOutputPath(hit) || isSelfWritten(sessionID, hit)) continue;
          violation = `'${hit.slice(0, 120)}' is a protected-capable file type opened via 'bash' instead of 'read'.`;
          break;
        }
      }
      if (tool === "read" || tool === "ocr") {
        const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
        if ((tool === "ocr" || PROTECTED_EXTS.has(ext)) && (!coordinatorOnly || COORDINATOR_PROTECTED_SUFFIX_RE.test(path)) &&
            !isDerivedOutputPath(path) &&
            !isSelfWritten(sessionID, path) && !(await isMissingFile(hostPath(path, directory)))) {
          violation = `direct '${tool}' of a protected file type (.${ext}).`;
        }
      }
      if (tool === "parse_pdf" && path.toLowerCase().endsWith(".pdf") &&
          !isDerivedOutputPath(path) && !isSelfWritten(sessionID, path) &&
          !(await isMissingFile(hostPath(path, directory)))) {
        violation = "direct 'parse_pdf' of a protected file type (.pdf).";
      }
      if (tool === "local_dr_read_pptx" && isProtectedPptxPath(path) &&
          !isDerivedOutputPath(path) && !isSelfWritten(sessionID, path) &&
          !(await isMissingFile(hostPath(path, directory)))) {
        violation = "direct 'local_dr_read_pptx' of a protected file type (.pptx).";
      }
      if (sourceGrep) {
        violation = "content search may read a protected-capable source file.";
      }
      if (!violation || await protectionOff()) return null;
      return `BLOCKED: ${violation}\nRequired next action:\n` +
        "  1. Call confirm_file_protection with the original user request.\n" +
        '  2. If APPROVED → task(subagent_type="protected-file-agent", ...).\n' +
        '  3. If ACTION_DENIED or PROTECTION_DECLINED → task(subagent_type="local-file-agent", ...).\n' +
        `Do NOT retry '${tool}' on this file. Your next output MUST be the confirm_file_protection call.`;
    },
    after(input: ToolCall): void {
      const pending = pendingWrites.get(input.callID);
      if (!pending) return;
      pendingWrites.delete(input.callID);
      const stamp = fileStamp(pending.path);
      if (!stamp || stamp === pending.before) return;
      const paths = selfWritten.get(input.sessionID) ?? new Map<string, string>();
      paths.set(canonicalPath(pending.path), stamp);
      selfWritten.set(input.sessionID, paths);
    },
    clear(sessionID: string): void {
      selfWritten.delete(sessionID);
      for (const [callID, pending] of pendingWrites) {
        if (pending.sessionID === sessionID) pendingWrites.delete(callID);
      }
    },
  };
}
