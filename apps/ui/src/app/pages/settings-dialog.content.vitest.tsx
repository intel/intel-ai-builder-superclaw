/**
 * Scheduler details backdrop (#4082). The backdrop must sit outside the
 * section scroll box: as an `absolute inset-0` child of the scroller it covers
 * only the first screen of content, scrolls away with it, and lets the wheel
 * scroll the cards behind it.
 *
 * happy-dom lays nothing out, so this checks where the backdrop sits; the
 * scroll lock itself is checked in the installed app.
 */
import { onMount } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, test, vi } from "vitest";

import SettingsDialogContent, { type SettingsDialogContentProps } from "./settings-dialog.content";

// The real sections pull in most of the app; only the scheduler's open signal matters here.
vi.mock("./scheduled", () => ({
  default: (props: { onDetailsOpenChange?: (open: boolean) => void }) => {
    onMount(() => props.onDetailsOpenChange?.(true));
    return <div data-testid="stub-scheduled" />;
  },
}));
vi.mock("./extensions", () => ({ default: () => null }));
vi.mock("./config", () => ({ default: () => null }));
vi.mock("./settings", () => ({ default: () => null }));
vi.mock("./skills", () => ({ default: () => null }));
vi.mock("./identities", () => ({ default: () => null }));
vi.mock("../components/file-preview-modal", () => ({ default: () => null }));
vi.mock("~/features/agent-creator", () => ({
  AgentCreatorView: () => null,
  ensureAgentMarkdownMode: (markdown: string) => markdown,
  generateAgentMarkdown: () => "",
}));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

test("the scheduler backdrop covers the scroll box from outside it", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  // Only the props the scheduled section reads on mount are needed.
  const props = {
    section: "scheduled",
    onSectionChange: () => {},
    developerMode: true,
    refreshScheduledJobs: () => Promise.resolve(),
  } as unknown as SettingsDialogContentProps;
  dispose = render(() => <SettingsDialogContent {...props} />, host);

  const backdrop = host.querySelector<HTMLElement>('[data-testid="scheduler-content-backdrop"]');
  const scheduled = host.querySelector<HTMLElement>('[data-testid="stub-scheduled"]');
  expect(backdrop).not.toBeNull();
  const scroller = scheduled?.closest<HTMLElement>(".overflow-y-auto");
  expect(scroller).not.toBeNull();

  // Inside any scroll box, `inset-0` tracks the content, not the visible area.
  expect(backdrop?.closest(".overflow-y-auto, .overflow-auto")).toBeNull();
  // A sibling of the scroller, so `inset-0` sizes to the box the user sees.
  expect(backdrop?.parentElement).toBe(scroller?.parentElement);
  // It only blocks input; the cards behind it stay sharp.
  expect(backdrop?.className).not.toContain("blur");
});
