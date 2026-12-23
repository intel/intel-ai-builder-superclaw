import { createRoot } from "solid-js";
import { describe, expect, test, vi } from "vitest";
import type { WorkspaceDisplay } from "../types";

const filesystem = vi.hoisted(() => ({ exists: vi.fn() }));
vi.mock("../utils", async (importOriginal) => ({
  ...await importOriginal<typeof import("../utils")>(),
  isTauriRuntime: () => true,
}));
vi.mock("../lib/tauri", () => ({
  workspaceFileExists: filesystem.exists,
  workspaceFileSize: vi.fn(),
  readWorkspaceFileBase64: vi.fn(),
}));
vi.mock("@tauri-apps/api/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
  homeDir: async () => "C:/Users/test",
}));

import { createLocalFiles } from "./session.local-files";

describe("retryFilePath", () => {
  test("checks an unmapped remote workspace through its server", async () => {
    const remoteFileExists = vi.fn(async () => true);
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "remote-a", workspaceType: "remote", path: "/workspace", baseUrl: "https://example.test" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("/workspace/report.pdf")).toBe("/workspace/report.pdf");
      expect(remoteFileExists).toHaveBeenCalledWith("report.pdf", "file");
      dispose();
    });
  });

  test("checks host-backed workspaces through the local filesystem", async () => {
    filesystem.exists.mockResolvedValueOnce(true);
    const remoteFileExists = vi.fn();
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "local-a", workspaceType: "local" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "C:/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("report.pdf")).toBe("C:/workspace/report.pdf");
      expect(filesystem.exists).toHaveBeenCalledWith("C:/workspace/report.pdf", "C:/workspace");
      expect(remoteFileExists).not.toHaveBeenCalled();
      dispose();
    });
  });

  test("returns the absolute runtime outbox fallback that actually exists", async () => {
    filesystem.exists.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "local-a", workspaceType: "local" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "C:/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists: vi.fn(),
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("outbox/report.pdf")).toBe("C:/workspace/.opencode/openwork/outbox/report.pdf");
      expect(filesystem.exists).toHaveBeenNthCalledWith(2, "C:/workspace/.opencode/openwork/outbox/report.pdf", "C:/workspace");
      expect(await localFiles.retryFilePath("outbox/../report.pdf")).toBe(null);
      dispose();
    });
  });

  test("resolves the outbox fallback within the remote workspace", async () => {
    const remoteFileExists = vi.fn(async (path: string) => path === ".opencode/openwork/outbox/report.pdf");
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "remote-a", workspaceType: "remote", path: "/workspace", baseUrl: "https://example.test" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("outbox/report.pdf")).toBe("/workspace/.opencode/openwork/outbox/report.pdf");
      expect(remoteFileExists.mock.calls.map(([path]) => path)).toEqual(["outbox/report.pdf", ".opencode/openwork/outbox/report.pdf"]);
      remoteFileExists.mockClear();
      expect(await localFiles.retryFilePath("/workspace/outbox/report.pdf")).toBe("/workspace/.opencode/openwork/outbox/report.pdf");
      dispose();
    });
  });

  test("checks each remote candidate once for an absolute workspace path", async () => {
    const remoteFileExists = vi.fn(async (_path: string) => false);
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "remote-a", workspaceType: "remote", path: "/workspace", baseUrl: "https://example.test" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("/workspace/outbox/report.pdf")).toBe(null);
      expect(remoteFileExists.mock.calls.map(([path]) => path)).toEqual(["outbox/report.pdf", ".opencode/openwork/outbox/report.pdf"]);
      dispose();
    });
  });

  test("does not check a different workspace after host-root resolution", async () => {
    let workspaceId = "remote-a";
    const remoteFileExists = vi.fn(async () => true);
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: workspaceId, workspaceType: "remote", path: "/workspace", baseUrl: "https://example.test" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      const check = localFiles.retryFilePath("/workspace/report.pdf");
      workspaceId = "remote-b";
      expect(await check).toBe(null);
      expect(remoteFileExists).not.toHaveBeenCalled();
      dispose();
    });
  });

  test("never dispatches the mapped host path for a remote runtime", async () => {
    filesystem.exists.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "remote-a", workspaceType: "remote", directory: "C:/host-project", path: "/workspace" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists: vi.fn(),
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("outbox/report.pdf")).toBe("/workspace/.opencode/openwork/outbox/report.pdf");
      expect(filesystem.exists).toHaveBeenNthCalledWith(2, "C:/host-project/.opencode/openwork/outbox/report.pdf", "C:/host-project");
      dispose();
    });
  });

  test("preserves folder kind when validating an unmapped remote selection", async () => {
    const remoteFileExists = vi.fn(async () => true);
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: "remote-a", workspaceType: "remote", path: "/workspace", baseUrl: "https://example.test" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("docs", "folder")).toBe("/workspace/docs");
      expect(remoteFileExists).toHaveBeenCalledWith("docs", "folder");
      dispose();
    });
  });

  test("stops fallback lookup when the workspace changes during a check", async () => {
    let workspaceId = "remote-a";
    const remoteFileExists = vi.fn(async () => { workspaceId = "remote-b"; return false; });
    await createRoot(async (dispose) => {
      const localFiles = createLocalFiles({
        workspaceDisplay: () => ({ id: workspaceId, workspaceType: "remote", path: "/workspace", baseUrl: "https://example.test" }) as WorkspaceDisplay,
        activeWorkspaceRoot: () => "/workspace",
        selectedSessionId: () => "session-a",
        remoteFileExists,
        artifacts: () => [], developerMode: () => false, touchedFiles: () => [],
      });
      expect(await localFiles.retryFilePath("outbox/report.pdf")).toBe(null);
      expect(remoteFileExists).toHaveBeenCalledTimes(1);
      dispose();
    });
  });
});