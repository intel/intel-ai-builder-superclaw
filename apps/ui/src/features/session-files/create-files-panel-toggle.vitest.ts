import { describe, expect, test } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { createFilesPanelToggle } from "./create-files-panel-toggle";

describe("createFilesPanelToggle", () => {
  test("opening the panel reloads it; closing does not", () => {
    let reloads = 0;
    const [expanded, setExpanded] = createSignal(false);
    const panel = createRoot(() =>
      createFilesPanelToggle({ sessionId: () => "s-toggle", expanded, setExpanded, onOpen: () => (reloads += 1) }),
    );
    setExpanded(false);
    panel.toggle();
    expect(expanded()).toBe(true);
    expect(reloads).toBe(1);
    panel.open();
    expect(reloads).toBe(1);
    panel.close();
    expect(reloads).toBe(1);
    panel.open();
    expect(reloads).toBe(2);
  });
});
