/** Chats whose Files panel was left open, most recent last. A chat not listed is closed. */
const STORAGE_KEY = "openwork.session-files.open.v1";
const MAX_REMEMBERED = 200;

function read(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return [];
    throw error;
  }
}

function write(ids: string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids.slice(-MAX_REMEMBERED)));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

export function isFilesPanelOpen(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId) && read().includes(sessionId as string);
}

export function rememberFilesPanelOpen(sessionId: string | null | undefined, open: boolean): void {
  if (!sessionId) return;
  const rest = read().filter((id) => id !== sessionId);
  write(open ? [...rest, sessionId] : rest);
}
