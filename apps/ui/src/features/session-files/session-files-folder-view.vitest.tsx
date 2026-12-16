import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";
import type { SessionFolderEntry, SessionFolderFilter, SessionFolderResponse } from "@different-ai/openwork-contracts/session-files";

import { t } from "../../i18n";
import { SessionFilesFolderView } from "./session-files-folder-view";

type Request = { path: string; q?: string; filter?: SessionFolderFilter; resolve: (response: SessionFolderResponse) => void };

const file = (path: string): SessionFolderEntry => ({
  path,
  name: path.split("/").at(-1) ?? path,
  kind: "file",
  changed: false,
  read: false,
  protected: false,
});
const folder = (path: string, fileCount: number): SessionFolderEntry => ({ ...file(path), kind: "folder", fileCount });
const reply = (path: string, ...entries: SessionFolderEntry[]): SessionFolderResponse => ({ path, entries, truncated: false });

function renderView() {
  const requests: Request[] = [];
  const [path, setPath] = createSignal<string | null>("inbox/Q3");
  render(() => (
    <SessionFilesFolderView
      rootPath="inbox/Q3"
      path={path() ?? "inbox/Q3"}
      origin="attached"
      version={0}
      loadFolder={(folderPath, options) =>
        new Promise((resolve) => requests.push({ path: folderPath, ...options, resolve }))
      }
      onNavigate={setPath}
      renderRow={(row, _query, showFolder) => (
        <button
          type="button"
          data-testid="folder-row"
          data-show-folder={String(showFolder)}
          onClick={() => row.kind === "folder" && setPath(row.path)}
        >
          {row.name}
        </button>
      )}
    />
  ));
  const rowNames = () => screen.queryAllByTestId("folder-row").map((row) => row.textContent);
  return { requests, path, rowNames };
}

afterEach(() => cleanup());

describe("SessionFilesFolderView", () => {
  test("drills into a subfolder and goes back up, then out of the folder", async () => {
    const { requests, path, rowNames } = renderView();
    await waitFor(() => expect(requests).toHaveLength(1));
    requests[0]?.resolve(reply("inbox/Q3", folder("inbox/Q3/2024", 1), file("inbox/Q3/a.pdf")));
    await waitFor(() => expect(rowNames()).toEqual(["2024", "a.pdf"]));

    fireEvent.click(screen.getByText("2024"));
    await waitFor(() => expect(requests.at(-1)?.path).toBe("inbox/Q3/2024"));
    requests.at(-1)?.resolve(reply("inbox/Q3/2024", file("inbox/Q3/2024/c.pdf")));
    await waitFor(() => expect(rowNames()).toEqual(["c.pdf"]));

    fireEvent.click(screen.getByRole("button", { name: t("session_files.back") }));
    expect(path()).toBe("inbox/Q3");
    await waitFor(() => expect(requests.at(-1)?.path).toBe("inbox/Q3"));

    fireEvent.click(screen.getByRole("button", { name: t("session_files.back") }));
    expect(path()).toBeNull();
  });

  test("searches and filters within the folder", async () => {
    const { requests, rowNames } = renderView();
    await waitFor(() => expect(requests).toHaveLength(1));
    requests[0]?.resolve(reply("inbox/Q3", file("inbox/Q3/a.pdf"), file("inbox/Q3/b.pdf")));
    await waitFor(() => expect(rowNames()).toEqual(["a.pdf", "b.pdf"]));

    fireEvent.input(screen.getByRole("searchbox"), { target: { value: "c.pdf" } });
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ path: "inbox/Q3", q: "c.pdf", filter: "all" }));
    requests.at(-1)?.resolve(reply("inbox/Q3", file("inbox/Q3/2024/c.pdf")));
    await waitFor(() => expect(rowNames()).toEqual(["c.pdf"]));

    fireEvent.click(screen.getByRole("radio", { name: t("session_files.filter_changed") }));
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ q: "c.pdf", filter: "changed" }));
    requests.at(-1)?.resolve(reply("inbox/Q3"));
    await waitFor(() => expect(screen.getByText(t("session_files.no_matches"))).toBeTruthy());
  });

  test("a filter lists subfolder files, so rows show their folder", async () => {
    const { requests } = renderView();
    await waitFor(() => expect(requests).toHaveLength(1));
    requests[0]?.resolve(reply("inbox/Q3", file("inbox/Q3/a.pdf")));
    expect((await screen.findByText("a.pdf")).dataset.showFolder).toBe("false");

    fireEvent.click(screen.getByRole("radio", { name: t("session_files.filter_read") }));
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ q: undefined, filter: "read" }));
    requests.at(-1)?.resolve(reply("inbox/Q3", file("inbox/Q3/2024/report.csv"), file("inbox/Q3/2025/report.csv")));
    await waitFor(() => expect(screen.getAllByText("report.csv").map((row) => row.dataset.showFolder)).toEqual(["true", "true"]));
  });

  test("going back to a folder past the shown rows focuses the folder search", async () => {
    const { requests } = renderView();
    await waitFor(() => expect(requests).toHaveLength(1));
    const subfolders = Array.from({ length: 25 }, (_, index) => folder(`inbox/Q3/f${String(index).padStart(2, "0")}`, 1));
    requests[0]?.resolve(reply("inbox/Q3", ...subfolders));
    fireEvent.click(await screen.findByText(/^Show all/));
    fireEvent.click(await screen.findByText("f22"));
    await waitFor(() => expect(requests.at(-1)?.path).toBe("inbox/Q3/f22"));
    requests.at(-1)?.resolve(reply("inbox/Q3/f22", file("inbox/Q3/f22/x.pdf")));
    (await screen.findByText("x.pdf")).focus();
    expect(document.activeElement?.textContent).toBe("x.pdf");

    fireEvent.click(screen.getByRole("button", { name: t("session_files.back") }));
    await waitFor(() => expect(requests.at(-1)?.path).toBe("inbox/Q3"));
    requests.at(-1)?.resolve(reply("inbox/Q3", ...subfolders));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("searchbox")));
  });

  test("a listing that arrives after leaving its folder is not shown", async () => {
    const { requests, rowNames } = renderView();
    await waitFor(() => expect(requests).toHaveLength(1));
    requests[0]?.resolve(reply("inbox/Q3", folder("inbox/Q3/2024", 1)));
    await waitFor(() => expect(rowNames()).toEqual(["2024"]));

    fireEvent.click(screen.getByText("2024"));
    await waitFor(() => expect(requests.at(-1)?.path).toBe("inbox/Q3/2024"));
    const late = requests.at(-1);
    fireEvent.click(screen.getByRole("button", { name: t("session_files.back") }));
    await waitFor(() => expect(requests.at(-1)?.path).toBe("inbox/Q3"));
    requests.at(-1)?.resolve(reply("inbox/Q3", folder("inbox/Q3/2024", 1), file("inbox/Q3/a.pdf")));
    await waitFor(() => expect(rowNames()).toEqual(["2024", "a.pdf"]));

    late?.resolve(reply("inbox/Q3/2024", file("inbox/Q3/2024/c.pdf")));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rowNames()).toEqual(["2024", "a.pdf"]);
  });
});
