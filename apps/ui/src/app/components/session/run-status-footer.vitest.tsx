import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, expect, test } from "vitest";

import { RunStatusFooter, type RunStatusFooterProps } from "./run-status-footer";

afterEach(() => cleanup());

const renderFooter = (overrides: Partial<RunStatusFooterProps> = {}) =>
  render(() => (
    <RunStatusFooter
      phase="thinking"
      label="Working"
      elapsedLabel="7.0s"
      showElapsed={false}
      stallStage="none"
      stallLabel={null}
      onStop={() => undefined}
      {...overrides}
    />
  ));

test("hides the live timer for a normal user", () => {
  const { container } = renderFooter();
  expect(container.textContent).not.toContain("7.0s");
});

test("shows the live timer in developer or debug builds", () => {
  const { container } = renderFooter({ showElapsed: true });
  expect(container.textContent).toContain("7.0s");
});

test("still tells a normal user how long the run has been silent", () => {
  const { container } = renderFooter({
    stallStage: "soft",
    stallLabel: "Still working · no new activity for 1m 3s",
  });
  expect(container.textContent).toContain("no new activity for 1m 3s");
});

test("uses the assistant reply width", () => {
  const { container } = renderFooter();
  expect(container.querySelector(".max-w-\\[760px\\]")).not.toBeNull();
});

test("the hard stall row offers Stop only", () => {
  const { getByRole, queryByRole } = renderFooter({
    stallStage: "hard",
    stallLabel: "No activity for 10m 0s. The agent may be stuck.",
  });
  expect(getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(queryByRole("button", { name: "Retry" })).toBeNull();
});

test("the live region announces a stable message, not the ticking duration", () => {
  const { container } = renderFooter({
    showElapsed: true,
    stallStage: "soft",
    stallLabel: "Still working · no new activity for 1m 3s",
  });
  const region = container.querySelector("[role=status]");
  expect(region?.textContent).toBe("Still working, no recent activity.");
  expect(region?.textContent).not.toMatch(/\d/);
});
