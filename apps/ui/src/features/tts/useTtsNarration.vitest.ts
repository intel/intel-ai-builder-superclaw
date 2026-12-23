/**
 * Auto-narration's streaming path in `useTtsNarration.ts`, which is an effect
 * over `activeMessages`. Effects are inert under `bun test` (solid resolves to
 * its SSR build there), so this can only be covered from this lane; the hook's
 * imperative functions stay in `useTtsNarration.test.ts`.
 */
import { describe, expect, test, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";

import type { MessageWithParts } from "~/shared/types/session";

import { useTtsNarration } from "./useTtsNarration";

const { pushed, hub } = vi.hoisted(() => ({
  pushed: [] as string[],
  hub: {
    fetch: (_input: unknown, _init?: unknown): Promise<Response> =>
      Promise.reject(new Error("no hub in this test")),
  },
}));

vi.mock("~/shared/platform/tts-narrator", () => ({
  TtsNarrator: class {
    private enabled = false;
    setEnabled(on: boolean) {
      this.enabled = on;
    }
    isEnabled() {
      return this.enabled;
    }
    beginTurn() {}
    finishTurn() {}
    pushText(text: string) {
      pushed.push(text);
    }
    stop() {}
    speak() {
      return false;
    }
  },
}));

vi.mock("~/shared/platform/transport/servicehub", () => ({
  resolveServiceHubFetch: () => (input: unknown, init?: unknown) => hub.fetch(input, init),
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const user = (id: string) =>
  ({ info: { id, role: "user" }, parts: [] }) as unknown as MessageWithParts;

const streamingReply = (id: string, text: string) =>
  ({
    info: { id, role: "assistant", time: {} },
    parts: [{ id: `${id}-p`, type: "text", text }],
  }) as unknown as MessageWithParts;

function mount(options?: { narrationOn?: boolean }) {
  pushed.length = 0;
  const [messages, setMessages] = createSignal<MessageWithParts[]>([]);
  let dispose = () => {};
  const tts = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const hook = useTtsNarration(
      () => "http://127.0.0.1:1",
      () => "token",
      messages,
      { show: () => 1, update: () => true, dismiss: () => {} },
    );
    hook.setNarrationOn(options?.narrationOn ?? true);
    return hook;
  });
  return { tts, setMessages, dispose };
}

describe("auto-narration of a streaming reply", () => {
  test("each streaming update of the current reply is pushed to the narrator", async () => {
    const { setMessages, dispose } = mount();
    await flush();

    setMessages([user("u1"), streamingReply("a1", "First sentence.")]);
    await flush();
    setMessages([user("u1"), streamingReply("a1", "First sentence. Second one.")]);
    await flush();

    expect(pushed).toEqual(["First sentence.", "First sentence. Second one."]);
    dispose();
  });

  test("after stopNarration, more text for the interrupted reply is not pushed again", async () => {
    const { tts, setMessages, dispose } = mount();
    await flush();

    setMessages([user("u1"), streamingReply("a1", "First sentence.")]);
    await flush();
    tts.stopNarration();
    setMessages([user("u1"), streamingReply("a1", "First sentence. Second one.")]);
    await flush();

    expect(pushed).toEqual(["First sentence."]);
    expect(tts.narrationOn()).toBe(true);
    dispose();
  });

  test("dictation while narration is still starting keeps the streaming reply silent once it is ready", async () => {
    // Narration off stands in for the toggle's cold start; setNarrationOn(true)
    // below is the delayed ready arriving after dictation began.
    const { tts, setMessages, dispose } = mount({ narrationOn: false });
    await flush();

    setMessages([user("u1"), streamingReply("a1", "First sentence.")]);
    await flush();
    tts.stopNarration();
    tts.setNarrationOn(true);
    await flush();
    setMessages([user("u1"), streamingReply("a1", "First sentence. Second one.")]);
    await flush();
    expect(pushed).toEqual([]);

    setMessages([
      user("u1"),
      streamingReply("a1", "First sentence. Second one."),
      user("u2"),
      streamingReply("a2", "A new reply."),
    ]);
    await flush();
    expect(pushed).toEqual(["A new reply."]);
    dispose();
  });

  test("a later assistant message in the interrupted turn stays silent", async () => {
    const { tts, setMessages, dispose } = mount();
    await flush();

    setMessages([user("u1"), streamingReply("a1", "First sentence.")]);
    await flush();
    tts.stopNarration();
    // A tool-using turn opens a second assistant message under the same user message.
    setMessages([
      user("u1"),
      streamingReply("a1", "First sentence."),
      streamingReply("a1b", "After the tool call."),
    ]);
    await flush();
    expect(pushed).toEqual(["First sentence."]);

    setMessages([
      user("u1"),
      streamingReply("a1", "First sentence."),
      streamingReply("a1b", "After the tool call."),
      user("u2"),
      streamingReply("a2", "A new reply."),
    ]);
    await flush();
    expect(pushed).toEqual(["First sentence.", "A new reply."]);
    dispose();
  });

  test("the next reply after an interruption is still narrated", async () => {
    const { tts, setMessages, dispose } = mount();
    await flush();

    setMessages([user("u1"), streamingReply("a1", "First sentence.")]);
    await flush();
    tts.stopNarration();
    setMessages([
      user("u1"),
      streamingReply("a1", "First sentence."),
      user("u2"),
      streamingReply("a2", "A new reply."),
    ]);
    await flush();

    expect(pushed).toEqual(["First sentence.", "A new reply."]);
    dispose();
  });
});

describe("a download bound to a hub", () => {
  test("switching hubs drops the run and releases the request waiting on it", async () => {
    const jsonOf = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
    hub.fetch = () => jsonOf({ state: "downloading", done_bytes: 1, total_bytes: 4, weights_present: false });
    const dismissed: number[] = [];
    const toast = { show: () => 7, update: () => true, dismiss: (id: number) => void dismissed.push(id) };
    const [base, setBase] = createSignal("http://127.0.0.1:1");
    let dispose = () => {};
    const tts = createRoot((d) => {
      dispose = d;
      return useTtsNarration(base, () => undefined, () => [], toast);
    });
    await flush();

    const toggled = tts.toggleNarration();
    await flush();
    await tts.confirmTtsDownload();
    expect(tts.state()).toBe("downloading");

    setBase("http://127.0.0.1:2");
    await flush();
    await toggled;

    expect(dismissed).toEqual([7]);
    expect(tts.state()).toBe("idle");
    expect(tts.narrationState()).toBe("off");
    dispose();
  });
});
