import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { PromptEditorDialog } from "./scheduled.prompt-editor";

afterEach(() => {
  cleanup();
});

function renderEditor(initial = "line one\nline two") {
  const [value, setValue] = createSignal(initial);
  const [open, setOpen] = createSignal(true);
  let closes = 0;
  render(() => (
    <PromptEditorDialog
      open={open()}
      value={value()}
      onInput={setValue}
      onClose={() => {
        closes += 1;
        setOpen(false);
      }}
    />
  ));
  return { value, closes: () => closes };
}

describe("PromptEditorDialog", () => {
  test("shows the current prompt in a focused textarea with the caret at the end", () => {
    renderEditor("abc\ndef");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("abc\ndef");
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe("abc\ndef".length);
  });

  test("passes typed text, including new lines, straight to onInput", () => {
    const { value } = renderEditor();
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "first\nsecond\nthird" } });
    expect(value()).toBe("first\nsecond\nthird");
  });

  test("Enter does not close the editor", () => {
    const { closes } = renderEditor();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(closes()).toBe(0);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("the collapse button closes the editor", () => {
    const { closes } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Collapse prompt" }));
    expect(closes()).toBe(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("collapse is the only button: saving stays with the create/edit dialog", () => {
    renderEditor();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Collapse prompt"]);
  });

  test("Escape closes the editor and does not reach other window listeners", () => {
    let leaked = 0;
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") leaked += 1;
    };
    window.addEventListener("keydown", onWindowKey);
    try {
      const { closes } = renderEditor();
      // Registered after the editor's own capture listener, on the same target
      // and phase: only stopImmediatePropagation keeps Escape from it.
      window.addEventListener("keydown", onWindowKey, true);
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
      expect(closes()).toBe(1);
      expect(leaked).toBe(0);
    } finally {
      window.removeEventListener("keydown", onWindowKey);
      window.removeEventListener("keydown", onWindowKey, true);
    }
  });

  test("Escape during IME composition is left to the IME", () => {
    const { closes } = renderEditor();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape", isComposing: true });
    expect(closes()).toBe(0);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("the textarea is named by the Prompt heading", () => {
    renderEditor();
    expect(screen.getByRole("textbox", { name: "Prompt" })).toBeTruthy();
  });

  test("clicking the backdrop keeps the editor open", () => {
    const { closes } = renderEditor();
    const backdrop = screen.getByRole("dialog").parentElement;
    expect(backdrop).toBeTruthy();
    fireEvent.click(backdrop as HTMLElement);
    expect(closes()).toBe(0);
  });
});
