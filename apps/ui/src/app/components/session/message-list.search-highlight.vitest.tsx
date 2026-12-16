import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, test } from "vitest";

import MessageList from "./message-list";
import type { SearchNavState } from "./message-list.search-nav";
import { createSearchHighlightBudget } from "../part-view.highlight";
import { PlatformProvider, type Platform } from "../../context/platform";
import type { MessageWithParts } from "../../types";

const platform: Platform = {
  platform: "web",
  openLink: () => undefined,
  restart: async () => undefined,
  notify: async () => undefined,
};

afterEach(() => cleanup());

/** Captures the nav controller/state callbacks MessageList registers, so a
 * test can drive Next/Prev exactly like the Session view does. The search
 * controller observes `scrollElement`, so the harness's root ref must be
 * assigned inline (in the same render pass as MessageList, like session.tsx's
 * real chat container) rather than from `render()`'s returned container,
 * which isn't available until after the component's own mount effects run. */
const createNavHarness = () => {
  let controller: { requestNav: (offset: number) => void } | null = null;
  let root: HTMLElement | undefined;
  const [state, setState] = createSignal<SearchNavState>({
    activeIndex: 0,
    total: 0,
  });
  return {
    props: {
      scrollElement: () => root,
      setSearchMatchController: (
        next: { requestNav: (offset: number) => void } | null,
      ) => {
        controller = next;
      },
      onSearchNavStateChange: (next: SearchNavState) => setState(next),
    },
    setRoot: (el: HTMLElement) => {
      root = el;
    },
    state,
    requestNav: (offset: number) => controller?.requestNav(offset),
  };
};

test("highlights matches when search opens on a mounted message and clears them when closed", async () => {
  const [query, setQuery] = createSignal("");
  const [matchingIds, setMatchingIds] = createSignal<ReadonlySet<string>>(new Set());
  const nav = createNavHarness();
  const message = {
    info: { id: "message-1", role: "user", sessionID: "session-1", time: { created: 1 } },
    parts: [{ id: "part-1", type: "text", text: "needle and needle" }],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={matchingIds()}
          searchHighlightQuery={query()}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  expect(container.querySelectorAll("mark[data-search-highlight]")).toHaveLength(0);
  setMatchingIds(new Set(["message-1"]));
  setQuery("needle");
  await waitFor(() => {
    expect(container.querySelectorAll("mark[data-search-highlight]")).toHaveLength(2);
    expect(nav.state().total).toBe(2);
    expect(container.innerHTML).not.toContain("outline-amber-7/50");
  });

  setQuery("");
  setMatchingIds(new Set<string>());
  await waitFor(() => {
    expect(container.querySelectorAll("mark[data-search-highlight]")).toHaveLength(0);
    expect(nav.state().total).toBe(0);
  });
});

test("caps rendered matches and reports when the shared occurrence budget truncates", async () => {
  const nav = createNavHarness();
  const budget = createSearchHighlightBudget(1);
  const message = {
    info: { id: "message-capped", role: "user", sessionID: "session-1", time: { created: 1 } },
    parts: [{ id: "part-capped", type: "text", text: "needle needle" }],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-capped"])}
          searchHighlightQuery="needle"
          searchHighlightBudget={budget}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    expect(container.querySelectorAll("mark[data-search-highlight]")).toHaveLength(1);
    expect(nav.state()).toMatchObject({ total: 1, truncated: true });
  });
});

test("highlights rendered assistant Markdown and moves the active mark with requestNav", async () => {
  const nav = createNavHarness();
  const message = {
    info: { id: "message-2", role: "assistant", sessionID: "session-1", time: { created: 1, completed: 2 } },
    parts: [{ id: "part-2", type: "text", text: "First **needle**. Second needle." }],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-2"])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    expect(container.querySelectorAll("mark[data-search-highlight]")).toHaveLength(2);
    expect(nav.state()).toEqual({ activeIndex: 0, total: 2 });
  });

  nav.requestNav(1);
  await waitFor(() => {
    expect(nav.state().activeIndex).toBe(1);
    expect(
      container.querySelectorAll("mark[data-search-highlight]")[1]
        ?.hasAttribute("data-search-highlight-active"),
    ).toBe(true);
  });
});

test("counts matches across coalesced source text parts in document order", async () => {
  const nav = createNavHarness();
  const message = {
    info: { id: "message-coalesced", role: "assistant", sessionID: "session-1", time: { created: 1, completed: 2 } },
    parts: [
      { id: "part-first", type: "text", text: "First needle. " },
      { id: "part-second", type: "text", text: "Second needle." },
    ],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-coalesced"])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    expect(container.querySelectorAll("mark[data-search-highlight]")).toHaveLength(2);
    expect(nav.state().total).toBe(2);
  });

  nav.requestNav(1);
  await waitFor(() => {
    const marks = container.querySelectorAll("mark[data-search-highlight]");
    expect(marks[1]?.hasAttribute("data-search-highlight-active")).toBe(true);
    expect(marks[1]?.textContent).toBe("needle");
  });
});

test("reveals and highlights a tool-step label from a collapsed activity", async () => {
  const nav = createNavHarness();
  const message = {
    info: {
      id: "message-tool-search",
      role: "assistant",
      sessionID: "session-1",
      time: { created: 1, completed: 2 },
    },
    parts: [
      {
        id: "tool-search-target",
        type: "tool",
        tool: "bash",
        state: {
          status: "completed",
          input: { description: "run the dedicated tool label search" },
          output: "output remains collapsed",
        },
      },
      {
        id: "tool-search-other",
        type: "tool",
        tool: "read",
        state: {
          status: "completed",
          input: { filePath: "src/example.ts" },
          output: "another hidden output",
        },
      },
    ],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-tool-search"])}
          searchHighlightQuery="dedicated tool label search"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    expect(
      container.querySelector(
        'mark[data-search-highlight][data-search-part-id="tool-search-target"]',
      )?.textContent,
    ).toBe("dedicated tool label search");
  });
});

test("reveals and highlights tool output that matches the query", async () => {
  const nav = createNavHarness();
  const message = {
    info: {
      id: "message-tool-output-search",
      role: "assistant",
      sessionID: "session-1",
      time: { created: 1, completed: 2 },
    },
    parts: [
      {
        id: "tool-output-target",
        type: "tool",
        tool: "bash",
        state: {
          status: "completed",
          input: { description: "unrelated label" },
          output: "visible needle output",
        },
      },
    ],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-tool-output-search"])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    const mark = container.querySelector(
      'mark[data-search-highlight][data-search-part-id="tool-output-target"]',
    );
    expect(mark?.textContent).toBe("needle");
    expect(mark?.closest("pre")?.textContent).toContain("visible needle output");
  });
});

test("keeps linked task collapsed by default and reveals matching child activity", async () => {
  const [query, setQuery] = createSignal("");
  const nav = createNavHarness();
  const message = {
    info: {
      id: "message-task-output-search",
      role: "assistant",
      sessionID: "session-1",
      time: { created: 1, completed: 2 },
    },
    parts: [
      {
        id: "task-output-target",
        type: "tool",
        tool: "task",
        state: {
          status: "completed",
          input: { subagent_type: "websearch", description: "Search the web" },
          metadata: { sessionId: "child-session" },
          output: "Task completed with unrelated summary text.",
        },
      },
    ],
  } as unknown as MessageWithParts;
  const childTool = {
    info: {
      id: "child-websearch-activity",
      role: "assistant",
      sessionID: "child-session",
      time: { created: 1, completed: 2 },
    },
    parts: [
      {
        id: "child-websearch-tool",
        type: "tool",
        tool: "bash",
        state: {
          status: "completed",
          input: { command: "search web" },
          output: "The child web search found the needle result.",
        },
      },
    ],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          getMessagesBySessionId={() => [childTool]}
          searchMatchMessageIds={new Set(["message-task-output-search"])}
          searchHighlightQuery={query()}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  expect(container.textContent).not.toContain("The child web search found");
  setQuery("needle");

  await waitFor(() => {
    const mark = container.querySelector(
      'mark[data-search-highlight][data-search-part-id="child-websearch-tool"]',
    );
    expect(mark?.textContent).toBe("needle");
    expect(mark?.closest("pre")?.textContent).toContain(
      "The child web search found the needle result.",
    );
    expect(container.textContent).not.toContain(
      "Task completed with unrelated summary text.",
    );
  });
});

test("reveals a match beyond a collapsed long-message preview", async () => {
  const nav = createNavHarness();
  const message = {
    info: { id: "message-long", role: "assistant", sessionID: "session-1", time: { created: 1, completed: 2 } },
    parts: [{ id: "part-long", type: "text", text: `${"prefix ".repeat(2_000)}needle` }],
  } as unknown as MessageWithParts;

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-long"])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    expect(container.querySelector("mark[data-search-highlight]")?.textContent).toBe("needle");
  });
});

test("counts and navigates late matches without mounting nonmatching virtual rows", async () => {
  const nav = createNavHarness();
  let root: HTMLElement | undefined;
  let maxMountedMessages = 0;
  const observer = new MutationObserver(() => {
    maxMountedMessages = Math.max(
      maxMountedMessages,
      root?.querySelectorAll("[data-message-id]").length ?? 0,
    );
  });
  const initialMessages = Array.from({ length: 501 }, (_, index) => {
    const hasMatch = index < 32 || index === 500;
    return {
      info: {
        id: `message-${index}`,
        role: index === 500 ? "assistant" : "user",
        sessionID: "session-1",
        time: { created: index },
      },
      parts: [
        {
          id: `part-${index}`,
          type: "text",
          text: index === 500
            ? "First **needle**. Second needle."
            : hasMatch
              ? `message ${index} contains needle`
              : `message ${index}`,
        },
      ],
    } as unknown as MessageWithParts;
  });
  const [messages, setMessages] = createSignal(initialMessages);

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div
        ref={(element) => {
          root = element;
          nav.setRoot(element);
          observer.observe(element, { childList: true, subtree: true });
        }}
      >
        <MessageList
          messages={messages()}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set([
            ...Array.from({ length: 32 }, (_, index) => `message-${index}`),
            "message-500",
          ])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    expect(container.querySelectorAll("[data-message-id]")).toHaveLength(1);
    expect(container.querySelector('[data-message-id="message-0"]')).not.toBeNull();
    expect(
      container
        .querySelector("[data-search-navigation-index]")
        ?.querySelectorAll("mark[data-search-highlight]"),
    ).toHaveLength(34);
    expect(nav.state()).toEqual({ activeIndex: 0, total: 34 });
  });
  observer.disconnect();
  expect(maxMountedMessages).toBeLessThanOrEqual(16);

  nav.requestNav(32);
  await waitFor(() => {
    const marks = container.querySelectorAll(
      'mark[data-search-highlight][data-search-part-id="part-500"]',
    );
    expect(marks).toHaveLength(2);
    expect(marks[0]?.hasAttribute("data-search-highlight-active")).toBe(true);
    expect(marks[1]?.hasAttribute("data-search-highlight-active")).toBe(false);
  });

  setMessages((current) =>
    current.map((message, index) =>
      index === 500
        ? {
            ...message,
            parts: [
              {
                ...(message.parts[0] as object),
                text: "First **needle**. Second needle. Third needle.",
              },
            ] as MessageWithParts["parts"],
          }
        : message,
    ),
  );
  await waitFor(() => {
    expect(nav.state().total).toBe(35);
  });
});

const hdrSearchMessage = (stage: "writing" | "reviewing") =>
  ({
    info: {
      id: "message-hdr-search",
      role: "assistant",
      sessionID: "session-1",
      time: { created: 1 },
    },
    parts: [
      {
        id: "hdr-search-target",
        type: "tool",
        tool: "hybrid_dr_post_polish_processor",
        state: {
          status: "completed",
          input: {},
          output: JSON.stringify({ summary: "Report saved to the needle folder" }),
          metadata: {
            webSearches: [
              { query: "needle benchmarks", results: [{ title: "NPU", url: "https://www.intel.com/npu" }] },
            ],
            hdrProgress: {
              phases: [
                { phase: "input_web", label: "Web research", status: "done" },
                { phase: "section_write", label: "Drafting sections", status: "running" },
              ],
              localFiles: [],
              sectionCount: 1,
              sections: [{ title: "Needle outlook", stage, attempt: 1 }],
            },
          },
        },
      },
    ],
  }) as unknown as MessageWithParts;

test("highlights Hybrid Deep Research results and opens the phases that match", async () => {
  const nav = createNavHarness();
  const [messages, setMessages] = createSignal([hdrSearchMessage("writing")]);
  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={messages()}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-hdr-search"])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));
  const marks = () =>
    Array.from(
      container.querySelectorAll('mark[data-search-highlight][data-search-part-id="hdr-search-target"]'),
      (mark) => mark.closest(".search-highlight-block, div")?.textContent,
    );

  await waitFor(() => {
    expect(marks()).toEqual([
      "needle benchmarks",
      "Needle outlook",
      "Report saved to the needle folder",
    ]);
  });
  expect(container.textContent).toContain("Writing draft 1");

  setMessages([hdrSearchMessage("reviewing")]);
  await waitFor(() => {
    expect(container.textContent).toContain("Reviewing draft 1");
    expect(marks()).toHaveLength(3);
  });
});

const hdrRowsMessage = {
  info: { id: "message-hdr-rows", role: "assistant", sessionID: "session-1", time: { created: 1, completed: 2 } },
  parts: [
    {
      id: "hdr-rows",
      type: "tool",
      tool: "hybrid_dr_post_polish_processor",
      state: {
        status: "completed",
        input: {},
        output: JSON.stringify({ summary: "Report saved." }),
        metadata: {
          webSearches: [{ query: "npu benchmarks", results: [{ title: "NPU", url: "https://news.example.com/a" }] }],
          hdrProgress: {
            phases: [
              { phase: "input_local", label: "Reading local data", status: "done" },
              { phase: "input_web", label: "Web research", status: "done" },
              { phase: "section_write", label: "Drafting sections", status: "done" },
            ],
            localFiles: ["q3-forecast.xlsx"],
            sectionCount: 1,
            sections: [{ title: "Thermal limits", stage: "done" }],
          },
        },
      },
    },
  ],
} as unknown as MessageWithParts;

const renderHdrSearch = (query: string) => {
  const nav = createNavHarness();
  return render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[hdrRowsMessage]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-hdr-rows"])}
          searchHighlightQuery={query}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  )).container;
};

test.each([
  ["forecast", "q3-forecast.xlsx"],
  ["thermal", "Thermal limits"],
])("opens Hybrid Deep Research to a match only in its rows (%s)", async (query, row) => {
  const container = renderHdrSearch(query);
  await waitFor(() => {
    const marks = container.querySelectorAll('mark[data-search-highlight][data-search-part-id="hdr-rows"]');
    expect(Array.from(marks, (mark) => mark.closest(".search-highlight-block")?.textContent)).toEqual([row]);
  });
});

test("leaves Hybrid Deep Research closed for a match only in a result URL it does not show", async () => {
  const container = renderHdrSearch("news.example");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(container.querySelector("#tool-output-hdr-rows")).toBeNull();
});

const NOTE_ONE = "I'll check the config needle first.";
const NOTE_TWO = "The comments contradict each other.";

const narratedMessage = () => {
  const readPart = (id: string) => ({
    id,
    type: "tool",
    tool: "read",
    state: { status: "completed", input: { filePath: "/w/a.ts" }, output: "x", time: { start: 1, end: 2 } },
  });
  return {
    info: { id: "message-narr", role: "assistant", sessionID: "session-1", time: { created: 1, completed: 2 } },
    parts: [
      { id: "part-s1", type: "step-start" },
      { id: "part-n1", type: "text", text: NOTE_ONE },
      readPart("tool-1"),
      { id: "part-n2", type: "text", text: NOTE_TWO },
      readPart("tool-2"),
      { id: "part-final", type: "text", text: "Final answer." },
    ],
  } as unknown as MessageWithParts;
};

const findNote = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll("div, p")).find(
    (el) => el.children.length === 0 && el.textContent === text,
  );

test("shows mid-turn narration as notes inside the expanded Activity block, not beside the answer", async () => {
  const nav = createNavHarness();
  const [expanded, setExpanded] = createSignal(new Set<string>());

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[narratedMessage()]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={expanded()}
          setExpandedStepIds={setExpanded}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => expect(container.textContent).toContain("Final answer."));
  expect(container.textContent).not.toContain(NOTE_ONE);
  expect(container.textContent).not.toContain(NOTE_TWO);

  const toggle = container.querySelector<HTMLElement>(
    '[data-row-kind="group"] [data-testid="tool-step-button"]',
  );
  expect(toggle).not.toBeNull();
  fireEvent.click(toggle as HTMLElement); // null asserted above

  await waitFor(() => {
    const noteOne = findNote(container, NOTE_ONE);
    const noteTwo = findNote(container, NOTE_TWO);
    const tools = container.querySelectorAll('[data-row-kind="tool"]');
    expect(noteOne).toBeDefined();
    expect(noteTwo).toBeDefined();
    expect(tools).toHaveLength(2);
    const follows = (a: Element | undefined, b: Element | undefined) =>
      Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(noteOne, tools[0])).toBe(true);
    expect(follows(tools[0], noteTwo)).toBe(true);
    expect(follows(noteTwo, tools[1])).toBe(true);
  });
});

test("a finished reply stays visible while a new prompt waits for its first assistant message", () => {
  const finished = {
    info: { id: "message-done", role: "assistant", sessionID: "session-1", time: { created: 1, completed: 2 } },
    parts: [{ id: "part-done", type: "text", text: "Previous completed reply." }],
  } as unknown as MessageWithParts;
  const nextPrompt = {
    info: { id: "message-next", role: "user", sessionID: "session-1", time: { created: 3 } },
    parts: [{ id: "part-next", type: "text", text: "Next question" }],
  } as unknown as MessageWithParts;
  const nav = createNavHarness();

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[finished, nextPrompt]}
          isStreaming
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  expect(container.textContent).toContain("Previous completed reply.");
});

test("an idle session with an uncompleted latest reply renders raw text without staying stuck in streaming mode", () => {
  const crashed = {
    info: { id: "message-crashed", role: "assistant", sessionID: "session-1", time: { created: Date.now() - 1_000 } },
    parts: [{ id: "part-crashed", type: "text", text: "Stopped with [visible]" }],
  } as unknown as MessageWithParts;
  const nav = createNavHarness();

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[crashed]}
          isStreaming={false}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  expect(container.textContent).toContain("Stopped with [visible]");
});

test("Show full message expands on pointerdown during streaming even when a delta remounts the block", async () => {
  const longText = "word ".repeat(2600);
  const makeMsg = (text: string) =>
    ({
      info: { id: "message-long-stream", role: "assistant", sessionID: "session-1", time: { created: Date.now() } },
      parts: [{ id: "part-expand-streaming", type: "text", text }],
    }) as unknown as MessageWithParts;
  const [messages, setMessages] = createSignal([makeMsg(longText)]);
  const nav = createNavHarness();

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={messages()}
          isStreaming
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  const expandBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("Show full message"),
  );
  expect(expandBtn).toBeDefined();

  // Simulate a streaming delta arriving before mouseup/click can fire.
  fireEvent.pointerDown(expandBtn as HTMLButtonElement, { button: 0 });
  setMessages([makeMsg(`${longText}more`)]);

  await waitFor(() => {
    const stillCollapsed = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Show full message"),
    );
    expect(stillCollapsed).toBeUndefined();
  });
});

test("expanding a streaming reply that crossed the collapse threshold keeps already revealed text instead of restarting", async () => {
  const nearThreshold = "alpha ".repeat(1998); // 11,988 chars (< 12,000)
  const makeMsg = (text: string) =>
    ({
      info: { id: "message-collapse-preserve", role: "assistant", sessionID: "session-1", time: { created: Date.now() } },
      parts: [{ id: "part-collapse-preserve", type: "text", text }],
    }) as unknown as MessageWithParts;
  const [messages, setMessages] = createSignal([makeMsg(nearThreshold)]);
  const nav = createNavHarness();

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={messages()}
          isStreaming
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    const content = container.querySelector(".markdown-content")?.textContent ?? "";
    expect(content.length).toBeGreaterThan(20);
  });
  const revealedBeforeCollapse = (container.querySelector(".markdown-content")?.textContent ?? "").length;

  // Cross the 12,000-char collapse threshold while streaming.
  setMessages([makeMsg(`${nearThreshold}${"beta ".repeat(50)}`)]);
  const expandBtn = await waitFor(() => {
    const btn = Array.from(container.querySelectorAll("button")).find((el) =>
      el.textContent?.includes("Show full message"),
    );
    expect(btn).toBeDefined();
    return btn as HTMLButtonElement;
  });

  fireEvent.pointerDown(expandBtn, { button: 0 });
  await waitFor(() => {
    const stillCollapsed = Array.from(container.querySelectorAll("button")).find((el) =>
      el.textContent?.includes("Show full message"),
    );
    expect(stillCollapsed).toBeUndefined();
    const content = container.querySelector(".markdown-content")?.textContent ?? "";
    expect(content.length).toBeGreaterThanOrEqual(revealedBeforeCollapse);
  });
});

test("renders markdown in a narration note and keeps its links inert", async () => {
  const message = narratedMessage();
  (message.parts[1] as { text: string }).text =
    "I'll **create the folder** then read [the docs](https://example.com/docs).";
  const nav = createNavHarness();
  const [expanded, setExpanded] = createSignal(new Set<string>());

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={expanded()}
          setExpandedStepIds={setExpanded}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => expect(container.textContent).toContain("Final answer."));
  fireEvent.click(
    container.querySelector<HTMLElement>(
      '[data-row-kind="group"] [data-testid="tool-step-button"]',
    ) as HTMLElement, // the group toggle exists while the block is collapsed
  );

  await waitFor(() => {
    const strong = Array.from(container.querySelectorAll("strong")).find(
      (el) => el.textContent === "create the folder",
    );
    expect(strong).toBeDefined();
  });
  expect(container.textContent).not.toContain("**");
  await waitFor(() => {
    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>("a")).find(
      (el) => el.textContent === "the docs",
    );
    expect(link).toBeDefined();
    expect(link?.hasAttribute("href")).toBe(false);
    expect(link?.getAttribute("tabindex")).toBe("-1");
    expect(link?.getAttribute("aria-disabled")).toBe("true");
  });
});

test("escapes raw HTML and unsafe links in a narration note", async () => {
  const message = narratedMessage();
  (message.parts[1] as { text: string }).text =
    'Look <img src=x onerror="window.__noteXss=1"> <script>window.__noteXss=2</script> [bad](javascript:window.__noteXss=3) [ok](https://example.com).';
  const nav = createNavHarness();
  const [expanded, setExpanded] = createSignal(new Set<string>());

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={expanded()}
          setExpandedStepIds={setExpanded}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => expect(container.textContent).toContain("Final answer."));
  fireEvent.click(
    container.querySelector<HTMLElement>(
      '[data-row-kind="group"] [data-testid="tool-step-button"]',
    ) as HTMLElement, // the group toggle exists while the block is collapsed
  );

  await waitFor(() => expect(container.textContent).toContain("Look"));
  expect(container.querySelector("img[onerror]")).toBeNull();
  expect(container.querySelector("script")).toBeNull();
  expect(container.innerHTML).not.toMatch(/href="javascript:/i);
  expect((window as unknown as { __noteXss?: number }).__noteXss).toBeUndefined();
});

test("reveals and highlights a narration note from a collapsed Activity block", async () => {
  const nav = createNavHarness();

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[narratedMessage()]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-narr"])}
          searchHighlightQuery="needle"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    const mark = container.querySelector(
      'mark[data-search-highlight][data-search-part-id="part-n1"]',
    );
    expect(mark?.textContent).toBe("needle");
  });
  expect(container.textContent).toContain(NOTE_TWO);
});

test("shows the safety notice, not the internal guard error, when a note quotes one", async () => {
  const message = narratedMessage();
  (message.parts[1] as { text: string }).text = [
    "BLOCKED: fetching the web via 'bash' (curl/wget/etc.) is not allowed from this agent.",
    "Required next action: emit a single tool call with name=\"task\".",
    "Do NOT retry 'bash' for this.",
  ].join("\n");
  const nav = createNavHarness();
  const [expanded, setExpanded] = createSignal(new Set<string>());

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={expanded()}
          setExpandedStepIds={setExpanded}
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => expect(container.textContent).toContain("Final answer."));
  fireEvent.click(
    container.querySelector<HTMLElement>(
      '[data-row-kind="group"] [data-testid="tool-step-button"]',
    ) as HTMLElement, // the group toggle exists while the block is collapsed
  );

  await waitFor(() => expect(container.textContent).toContain("Blocked by a SuperClaw safety rule"));
  expect(container.textContent).not.toContain("BLOCKED:");
  expect(container.textContent).not.toContain("Required next action");
});

test("reveals a collapsed note when the query spans its markdown formatting", async () => {
  const message = narratedMessage();
  (message.parts[1] as { text: string }).text = "Checking **config** file.";
  const nav = createNavHarness();

  const { container } = render(() => (
    <PlatformProvider value={platform}>
      <div ref={nav.setRoot}>
        <MessageList
          messages={[message]}
          developerMode={false}
          showThinking={false}
          expandedStepIds={new Set<string>()}
          setExpandedStepIds={() => undefined}
          searchMatchMessageIds={new Set(["message-narr"])}
          searchHighlightQuery="config file"
          {...nav.props}
        />
      </div>
    </PlatformProvider>
  ));

  await waitFor(() => {
    const marks = container.querySelectorAll(
      'mark[data-search-highlight][data-search-part-id="part-n1"]',
    );
    expect(marks.length).toBeGreaterThan(0);
  });
});
