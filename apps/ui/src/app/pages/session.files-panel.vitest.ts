import { describe, expect, test } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { SessionFilesResponse } from "@different-ai/openwork-contracts/session-files";
import type { OpenworkInboxList, OpenworkServerClient } from "../lib/openwork-server";
import { createSessionFilesActions } from "./session.files-panel";

const listing = (...paths: string[]): OpenworkInboxList =>
  ({ items: paths.map((path) => ({ id: path, path, kind: "file" })) }) as unknown as OpenworkInboxList;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(chatFiles: SessionFilesResponse | null = null) {
  const pending: Array<(list: OpenworkInboxList) => void> = [];
  const failures: Array<(error: Error) => void> = [];
  const deletes: Array<() => void> = [];
  const client = {
    listProjects: () =>
      new Promise<OpenworkInboxList>((resolve, reject) => {
        pending.push(resolve);
        failures.push(reject);
      }),
    deleteProjectItem: () => new Promise<void>((resolve) => deletes.push(resolve)),
  } as unknown as OpenworkServerClient;
  const [workspaceId, setWorkspaceId] = createSignal("ws-1");
  const [selected, setSelected] = createSignal<string[]>([]);
  const actions = createRoot(() =>
    createSessionFilesActions({
      serverClient: () => client,
      serverWorkspaceId: workspaceId,
      sessionId: () => "s-1",
      files: { data: () => chatFiles, loading: () => false, error: () => false, total: () => 0, refresh: async () => undefined,
        loadFolder: async () => {
          throw new Error("no folders in this test");
        },
      },
      selectedFiles: selected,
      setSelectedFiles: setSelected,
      setLeafFiles: () => undefined,
      prompt: () => "",
      setPrompt: () => undefined,
      notify: () => undefined,
    }),
  );
  const leafCount = () => actions.countSelected(selected());
  return { pending, failures, deletes, actions, selected, setSelected, setWorkspaceId, leafCount };
}

describe("before a hybrid deep research send", () => {
  test("folder counts settle from disk, not from the upload estimate", async () => {
    const { pending, actions, setSelected, leafCount } = setup();
    actions.noteUploaded(["Q3/d.md", "Q3/e.md", "Q3/f.md"]);
    setSelected(["projects/Q3/"]);
    expect(leafCount()).toBe(3);
    let settled: boolean | undefined;
    void actions.settleFolderCounts(["projects/Q3/"]).then((value) => (settled = value));
    await flush();
    expect(settled).toBeUndefined();
    pending[0]?.(listing("Q3/a.md", "Q3/b.md", "Q3/c.md", "Q3/d.md", "Q3/e.md", "Q3/f.md"));
    await flush();
    expect(settled).toBe(true);
    expect(leafCount()).toBe(6);
  });

  test("a listing that fails does not count as settled", async () => {
    const { failures, actions, setSelected } = setup();
    setSelected(["projects/Q3/"]);
    const settled = actions.settleFolderCounts(["projects/Q3/"]);
    failures[0]?.(new Error("offline"));
    expect(await settled).toBe(false);
  });

  test("no selected folder needs no listing", async () => {
    const { pending, actions } = setup();
    expect(await actions.settleFolderCounts(["projects/a.md"])).toBe(true);
    expect(pending).toHaveLength(0);
  });

  test("the selection being sent is counted, even after it is deselected during the wait", async () => {
    const { pending, actions, setSelected } = setup();
    const sending = ["projects/Q3/"];
    setSelected(sending);
    const settled = actions.settleFolderCounts(sending);
    setSelected([]);
    pending[0]?.(listing(...Array.from({ length: 6 }, (_, index) => `Q3/${index}.md`)));
    expect(await settled).toBe(true);
    expect(actions.countSelected(sending)).toBe(6);
  });
});

describe("deleting a file", () => {
  test("a delete that finishes after a workspace switch leaves the new workspace's selection", async () => {
    const { deletes, actions, selected, setSelected, setWorkspaceId } = setup();
    setSelected(["projects/report.md"]);
    const deleted = actions.deleteFile("report.md", 1);
    setWorkspaceId("ws-2");
    setSelected(["projects/report.md"]);
    deletes[0]?.();
    expect(await deleted).toBe(true);
    expect(selected()).toEqual(["projects/report.md"]);
  });
});

describe("selected folder counts", () => {
  test("an upload batch during a listing counts at once and the older listing is dropped", async () => {
    const { pending, actions, setSelected, leafCount } = setup();
    actions.noteUploaded(["docs/a.md", "docs/b.md"]);
    setSelected(["projects/docs/"]);
    expect(leafCount()).toBe(2);
    expect(pending).toHaveLength(1);

    actions.noteUploaded(["docs/c.md"]);
    expect(leafCount()).toBe(3);
    pending[0]?.(listing("docs/a.md", "docs/b.md"));
    await flush();
    expect(leafCount()).toBe(3);

    expect(pending).toHaveLength(2);
    pending[1]?.(listing("docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"));
    await flush();
    expect(leafCount()).toBe(4);
  });

  test("selecting another folder recounts", async () => {
    const { pending, setSelected, leafCount } = setup();
    setSelected(["projects/docs/"]);
    pending[0]?.(listing("docs/a.md"));
    await flush();
    setSelected(["projects/docs/", "projects/data/"]);
    expect(pending).toHaveLength(2);
    pending[1]?.(listing("docs/a.md", "data/x.csv", "data/y.csv"));
    await flush();
    expect(leafCount()).toBe(3);
  });

  test("an upload batch that a finished listing already holds is counted once", async () => {
    const { pending, actions, setSelected, leafCount } = setup();
    setSelected(["projects/docs/"]);
    pending[0]?.(listing("docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"));
    await flush();
    expect(leafCount()).toBe(4);
    actions.noteUploaded(["docs/d.md", "docs/e.md"]);
    expect(leafCount()).toBe(5);
  });

  test("before the first listing, uploads add to the chat's count for the folder", () => {
    const chat: SessionFilesResponse = {
      sessionId: "s-1",
      total: 1,
      items: [
        {
          path: "docs",
          name: "docs",
          kind: "folder",
          origin: "attached",
          changed: false,
          read: false,
          protected: false,
          lastUsedAt: 1,
          folder: { fileCount: 3, readCount: 0, changedCount: 0 },
        },
      ],
    };
    const { actions, setSelected, leafCount } = setup(chat);
    setSelected(["projects/docs/"]);
    expect(leafCount()).toBe(3);
    actions.noteUploaded(["docs/x.md", "docs/y.md", "docs/z.md"]);
    expect(leafCount()).toBe(6);
  });
});
