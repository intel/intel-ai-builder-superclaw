import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, test } from "vitest";

import MessageList from "./message-list";
import { PlatformProvider, type Platform } from "../../context/platform";
import type { MessageWithParts } from "../../types";

const platform: Platform = {
  platform: "web",
  openLink: () => undefined,
  restart: async () => undefined,
  notify: async () => undefined,
};

afterEach(() => cleanup());

const SHORT_TEXT = "Now checking the build output.";
const LONG_TEXT = `## Result\n\n- The build passes.\n- ${"Details ".repeat(50)}`;

const assistantMessage = (text: string, completed?: number): MessageWithParts =>
  ({
    info: {
      id: "message-pending",
      role: "assistant",
      sessionID: "session-1",
      time: { created: 1, ...(completed ? { completed } : {}) },
    },
    parts: [
      {
        id: "tool-1",
        type: "tool",
        tool: "read",
        state: { status: "completed", input: { filePath: "src/a.ts" }, output: "ok" },
      },
      { id: "text-1", type: "text", text },
    ],
  }) as unknown as MessageWithParts;

const renderList = (
  messages: () => MessageWithParts[],
  isStreaming: () => boolean,
) => {
  const [expanded, setExpanded] = createSignal(new Set<string>());
  return render(() => (
    <PlatformProvider value={platform}>
      <MessageList
        messages={messages()}
        isStreaming={isStreaming()}
        developerMode={false}
        showThinking={false}
        expandedStepIds={expanded()}
        setExpandedStepIds={setExpanded}
      />
    </PlatformProvider>
  ));
};

test("holds short text after the last tool while streaming, then shows it once the message completes", async () => {
  const [messages, setMessages] = createSignal([assistantMessage(SHORT_TEXT)]);
  const [streaming, setStreaming] = createSignal(true);
  const { container } = renderList(messages, streaming);

  await waitFor(() => {
    expect(container.querySelector('[data-testid="tool-step-row"], [data-testid="tool-step-button"]')).not.toBeNull();
  });
  expect(container.textContent).not.toContain(SHORT_TEXT);

  setMessages([assistantMessage(SHORT_TEXT, 2)]);
  setStreaming(false);
  await waitFor(() => {
    expect(container.textContent).toContain(SHORT_TEXT);
  });
});

test("shows a long structured answer while the message is still streaming", async () => {
  const [messages] = createSignal([assistantMessage(LONG_TEXT)]);
  const { container } = renderList(messages, () => true);

  await waitFor(() => {
    expect(container.textContent).toContain("The build passes.");
  });
});

const textOnlyMessage = (id: string, text: string): MessageWithParts =>
  ({
    info: { id, role: "assistant", sessionID: "session-1", time: { created: 1 } },
    parts: [{ id: `${id}-text`, type: "text", text }],
  }) as unknown as MessageWithParts;

test("streams a short reply live when no tool step has run in the turn", async () => {
  const { container } = renderList(() => [textOnlyMessage("message-chat", SHORT_TEXT)], () => true);

  await waitFor(() => {
    expect(container.textContent).toContain(SHORT_TEXT);
  });
});

test("holds short text in a later step of a turn that already ran a tool", async () => {
  const user = {
    info: { id: "message-user", role: "user", sessionID: "session-1", time: { created: 1 } },
    parts: [{ id: "text-user", type: "text", text: "Check the build" }],
  } as unknown as MessageWithParts;
  const earlierStep = assistantMessage("", 2);
  (earlierStep.parts as unknown[]).pop();
  const { container } = renderList(
    () => [user, earlierStep, textOnlyMessage("message-next", SHORT_TEXT)],
    () => true,
  );

  await waitFor(() => {
    expect(container.textContent).toContain("Check the build");
  });
  expect(container.textContent).not.toContain(SHORT_TEXT);
});

const turnMessage = (
  tools: Array<{ tool: string; input: Record<string, unknown> }>,
  text?: string,
  completed?: number,
): MessageWithParts =>
  ({
    info: {
      id: "message-live",
      role: "assistant",
      sessionID: "session-1",
      time: { created: 1, ...(completed ? { completed } : {}) },
    },
    parts: [
      ...tools.map(({ tool, input }, index) => ({
        id: `tool-live-${index}`,
        type: "tool",
        tool,
        state: { status: "completed", input, output: "ok" },
      })),
      ...(text ? [{ id: "text-live", type: "text", text }] : []),
    ],
  }) as unknown as MessageWithParts;

const READ = { tool: "read", input: { filePath: "src/a.ts" } };
const EDIT = { tool: "edit", input: { filePath: "src/a.ts" } };

test("labels a live Activity block Working while the answer has not started", async () => {
  const [messages] = createSignal([turnMessage([READ])]);
  const { container } = renderList(messages, () => true);

  await waitFor(() => {
    expect(container.textContent).toContain("Working");
  });
  expect(container.textContent).not.toContain("Completed activity");
});

test("labels a live mixed Activity block Working while the answer has not started", async () => {
  const [messages] = createSignal([turnMessage([READ, EDIT])]);
  const { container } = renderList(messages, () => true);

  await waitFor(() => {
    expect(container.textContent).toContain("Working");
  });
  expect(container.textContent).not.toContain("Completed activity");
});

test("labels the Activity block Completed activity once the answer block exists", async () => {
  const [messages] = createSignal([turnMessage([READ, EDIT], LONG_TEXT)]);
  const { container } = renderList(messages, () => true);

  await waitFor(() => {
    expect(container.textContent).toContain("The build passes.");
  });
  expect(container.textContent).toContain("Completed activity");
  expect(container.textContent).not.toContain("Working");
});

test("labels the Activity block Completed activity when the turn is not streaming", async () => {
  const [messages] = createSignal([turnMessage([READ, EDIT], undefined, 2)]);
  const { container } = renderList(messages, () => false);

  await waitFor(() => {
    expect(container.textContent).toContain("Completed activity");
  });
  expect(container.textContent).not.toContain("Working");
});

test("keeps trailing text of a message that finished with tool-calls out of the answer", async () => {
  const message = turnMessage([READ], "Step 4: list narration-test next.", 2);
  (message.info as { finish?: string }).finish = "tool-calls";
  const { container } = renderList(() => [message], () => false);

  await waitFor(() => {
    expect(container.textContent).toContain("Completed activity");
  });
  expect(container.textContent).not.toContain("Step 4: list narration-test next.");

  fireEvent.click(
    container.querySelector<HTMLElement>(
      '[data-row-kind="group"] [data-testid="tool-step-button"]',
    ) as HTMLElement, // the group toggle exists while the block is collapsed
  );
  await waitFor(() => {
    expect(container.textContent).toContain("Step 4: list narration-test next.");
  });
});

test("does not hide a short reply from an earlier run that never completed", async () => {
  const stale = {
    info: { id: "message-stale", role: "assistant", sessionID: "session-1", time: { created: 1 } },
    parts: [{ id: "text-stale", type: "text", text: SHORT_TEXT }],
  } as unknown as MessageWithParts;
  const user = {
    info: { id: "message-user", role: "user", sessionID: "session-1", time: { created: 2 } },
    parts: [{ id: "text-user", type: "text", text: "Next question" }],
  } as unknown as MessageWithParts;
  const { container } = renderList(() => [stale, user, turnMessage([READ])], () => true);

  await waitFor(() => {
    expect(container.textContent).toContain("Next question");
  });
  expect(container.textContent).toContain(SHORT_TEXT);
});

test("still shows the trailing text of a message that finished with stop as the answer", async () => {
  const message = turnMessage([READ], "All done, here is the result.", 2);
  (message.info as { finish?: string }).finish = "stop";
  const { container } = renderList(() => [message], () => false);

  await waitFor(() => {
    expect(container.textContent).toContain("All done, here is the result.");
  });
});
