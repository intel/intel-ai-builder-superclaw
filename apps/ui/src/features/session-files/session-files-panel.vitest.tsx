import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SessionFilesResponse } from "@different-ai/openwork-contracts/session-files";

import { t } from "../../i18n";
import type { SessionFilesSource } from "./create-session-files";
import { SessionFilesPanel } from "./session-files-panel";

const response: SessionFilesResponse = {
  sessionId: "session-1",
  total: 2,
  items: [
    { path: "a.md", name: "a.md", kind: "file", origin: "generated", changed: true, read: false, protected: false, lastUsedAt: 2 },
    { path: "b.md", name: "b.md", kind: "file", origin: "generated", changed: true, read: false, protected: false, lastUsedAt: 1 },
  ],
};

const files: SessionFilesSource = {
  data: () => response,
  loading: () => false,
  error: () => false,
  total: () => response.total,
  refresh: async () => undefined,
  loadFolder: async () => {
    throw new Error("no folders in this list");
  },
};

function renderPanel(onClose: () => void, onDelete: (path: string) => Promise<boolean> = async () => false) {
  const noop = () => undefined;
  return render(() => (
    <SessionFilesPanel
      files={files}
      connected
      sessionId="session-1"
      obsidianAvailable={false}
      selectedKeys={[]}
      isPreviewable={() => false}
      onPreview={noop}
      onReveal={noop}
      onOpenInObsidian={noop}
      onDelete={onDelete}
      onToggleSelect={noop}
      onAttachFiles={noop}
      onOpenWorkspaceInExplorer={noop}
      onClose={onClose}
    />
  ));
}

afterEach(() => cleanup());

describe("SessionFilesPanel delete confirmation", () => {
  test("keys pressed in the dialog do not reach the panel behind it", async () => {
    const onClose = vi.fn();
    renderPanel(onClose);

    const row = screen.getByRole("button", { name: "a.md" });
    const deleteButton = row.querySelector<HTMLButtonElement>(`button[aria-label="${t("session_files.action_delete")}"]`);
    expect(deleteButton).not.toBeNull();
    fireEvent.click(deleteButton as HTMLButtonElement);

    const dialog = await waitFor(() => screen.getByRole("alertdialog"));
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const focused = document.activeElement as HTMLElement;

    fireEvent.keyDown(focused, { key: "ArrowDown" });
    fireEvent.keyDown(focused, { key: "ArrowUp" });

    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.closest("[data-file-row]")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a row whose delete is still running cannot be deleted again", async () => {
    const onDelete = vi.fn(() => new Promise<boolean>(() => undefined));
    renderPanel(vi.fn(), onDelete);
    const clickDelete = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "a.md" }).querySelector(`button[aria-label="${t("session_files.action_delete")}"]`) as HTMLButtonElement,
      );

    clickDelete();
    const dialog = await waitFor(() => screen.getByRole("alertdialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: t("common.delete") }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));

    clickDelete();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
