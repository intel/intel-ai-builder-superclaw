import type { OpenworkServerClient } from "../lib/openwork-server";

export const retryRemoteFileExists = async (
  client: Pick<OpenworkServerClient, "createFileSession" | "readFileBatch" | "getFileCatalogSnapshot" | "closeFileSession"> | null,
  workspaceId: string | null,
  workspaceRoot: string,
  file: string,
  kind: "file" | "folder" = "file",
): Promise<boolean> => {
  if (!client || !workspaceId?.trim()) return false;
  const root = workspaceRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const normalized = file.trim().replace(/^file:\/\//i, "").replace(/\\/g, "/");
  const relative = root && normalized.startsWith(`${root}/`)
    ? normalized.slice(root.length + 1)
    : normalized.replace(/^\.\//, "");
  if (!relative || relative.startsWith("/") || relative.startsWith("~") || /^[a-z]:/i.test(relative) || relative.split("/").some((part) => !part || part === "." || part === "..")) return false;

  let sessionId: string | undefined;
  try {
    const created = await client.createFileSession(workspaceId, { write: false });
    sessionId = created.session.id;
    if (kind === "folder") {
      const result = await client.getFileCatalogSnapshot(sessionId, { prefix: relative, includeDirs: true, limit: 1 });
      return result.workspaceId === workspaceId && result.sessionId === sessionId &&
        result.items.some((item) => item.path === relative && item.kind === "dir");
    }
    const result = await client.readFileBatch(sessionId, [relative]);
    const item = result.items[0];
    return Boolean(item && item.path === relative && (item.ok || item.code === "file_too_large"));
  } catch {
    return false;
  } finally {
    if (sessionId) {
      try {
        await client.closeFileSession(sessionId);
      } catch {}
    }
  }
};