/**
 * The one processing file between raw backend parts and the rendered session
 * timeline. Everything here is pure; rendering lives in
 * `app/components/session/message-list*.tsx`.
 *
 * Pipeline, in order:
 *
 *   Part[] (one message — MessageList calls this for both user and assistant
 *   messages; groupMessageParts's `isUserMessage` flag is what keeps a
 *   user-authored part from being swept up by a model-output-only filter, e.g.
 *   isToolRejectOnlyTextPart in part-visibility.ts)
 *     → groupMessageParts()   — parts → MessageGroup[] (text / tool-steps)
 *     → splitTurnGroups()     — toolSteps (narration + tools) vs answer
 *     → toolStepsWithNotes()  — toolSteps → one "tool-steps" block, narration
 *       text riding inside it as text parts; MessageList adds a "message"
 *       block for the answer
 *     → mergeToolStepsBlocks() — fuses neighbouring tool-steps blocks across
 *       messages into the single collapsed "Activity" row
 *
 * `<For>` diffs by object identity, so block identity *is* DOM identity: a new
 * object for the same content remounts the row and destroys everything the DOM
 * owns — most visibly the Activity timeline's scroll offset. Everything in this
 * module is therefore pure and must stay pure; the two render caches in
 * `MessageList` depend on it.
 */
import type { Part } from "@opencode-ai/sdk/v2/client";

import type {
  MessageGroup,
  MessageWithParts,
  ToolStepMode,
} from "~/shared/types/session";
import { stripEmptyContentPlaceholder, stripModelPrefix } from "./model-ref";
import { sanitizeToolRejectMessages } from "./tool-reject-messages";
import {
  coalesceExplorationGroups,
  isExplorationToolPart,
  isVisibleTextPart,
} from "./part-visibility";

// ── Stage 1: parts → groups ────────────────────────────────────────────────

export function groupMessageParts(
  parts: Part[],
  messageId: string,
  isUserMessage = false,
): MessageGroup[] {
  const groups: MessageGroup[] = [];
  const explorationSteps: Part[] = [];
  const pendingReasoning: Part[] = [];
  let textBuffer = "";
  let textPartId: string | undefined;
  let toolStepsIndex = 0;

  const flushText = () => {
    if (!textBuffer) return;
    groups.push({
      type: "text",
      part: {
        type: "text",
        text: textBuffer,
        ...(textPartId ? { id: textPartId } : {}),
      } as unknown as Part,
    });
    textBuffer = "";
    textPartId = undefined;
  };

  const pushToolSteps = (stepParts: Part[], mode: ToolStepMode) => {
    if (!stepParts.length) return;
    groups.push({
      type: "tool-steps",
      id: `steps-${messageId}-${toolStepsIndex}`,
      parts: stepParts,
      mode,
    });
    toolStepsIndex += 1;
  };

  const flushExplorationSteps = () => {
    if (!explorationSteps.length) return;
    pushToolSteps(
      explorationSteps.splice(0, explorationSteps.length),
      "exploration",
    );
  };

  const flushPendingReasoning = () => {
    if (!pendingReasoning.length) return;
    pushToolSteps(
      pendingReasoning.splice(0, pendingReasoning.length),
      "standalone",
    );
  };

  parts.forEach((part) => {
    if (part.type === "text") {
      if (!isVisibleTextPart(part, { isUserMessage })) {
        return;
      }
      const rawText = (part as { text?: string }).text ?? "";
      flushPendingReasoning();
      flushExplorationSteps();
      // Agentic turns can prefix each text part and leave a leading litellm placeholder.
      if (!textBuffer) textPartId = part.id;
      textBuffer += stripEmptyContentPlaceholder(stripModelPrefix(rawText));
      return;
    }

    if (part.type === "agent") {
      flushPendingReasoning();
      flushExplorationSteps();
      const name = (part as { name?: string }).name ?? "";
      textPartId = undefined;
      textBuffer += name ? `@${name}` : "@agent";
      return;
    }

    if (part.type === "file") {
      flushPendingReasoning();
      flushExplorationSteps();
      flushText();
      groups.push({ type: "text", part });
      return;
    }

    if (part.type === "step-start" || part.type === "step-finish") {
      return;
    }

    flushText();

    if (part.type === "reasoning") {
      if (explorationSteps.length > 0) {
        explorationSteps.push(part);
      } else {
        pendingReasoning.push(part);
      }
      return;
    }

    if (isExplorationToolPart(part)) {
      if (pendingReasoning.length > 0) {
        explorationSteps.push(
          ...pendingReasoning.splice(0, pendingReasoning.length),
        );
      }
      explorationSteps.push(part);
      return;
    }

    flushPendingReasoning();
    flushExplorationSteps();
    pushToolSteps([part], "standalone");
  });

  flushText();

  flushPendingReasoning();
  flushExplorationSteps();

  return coalesceExplorationGroups(groups);
}

// ── Stage 2: split a message's groups into tool steps vs answer ────────────

export type TurnSplit = {
  /**
   * Everything up to and including the last tool-steps group, narration text
   * included (it rides inside the Activity block; see `toolStepsWithNotes`).
   * Empty when the message ran no tools.
   */
  toolSteps: MessageGroup[];
  /** Groups after the last tool-steps group — the reply. */
  answer: MessageGroup[];
};

/**
 * The agent loop only ends when the model replies *without* calling a tool, so
 * position — not content — decides what a text group is: text at or before the
 * last tool-steps group is narration (shown inside Activity); text after it is the reply. No length
 * thresholds, no tool-name allowlists, no content sniffing.
 */
export function splitTurnGroups(groups: MessageGroup[]): TurnSplit {
  let lastToolStepsIndex = -1;
  for (let index = 0; index < groups.length; index += 1) {
    if (groups[index].type === "tool-steps") lastToolStepsIndex = index;
  }
  return {
    toolSteps: groups.slice(0, lastToolStepsIndex + 1),
    answer: groups.slice(lastToolStepsIndex + 1),
  };
}

const ANSWER_TEXT_MIN_CHARS = 280;
const BLANK_LINE_RE = /\n\s*\n/;
const MARKDOWN_LINE_RE = /^(#{1,6}\s|\s*([-*+]|\d+\.)\s|\s*\|.*\|)/m;

/** Narration is one or two short sentences; length or markdown structure marks a real reply. */
export function isLikelyAnswerText(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.length > ANSWER_TEXT_MIN_CHARS ||
    BLANK_LINE_RE.test(trimmed) ||
    MARKDOWN_LINE_RE.test(trimmed) ||
    trimmed.includes("```")
  );
}

/** True when a message before the last one, in the same turn (after the last user message), ran a tool. */
export function turnRanToolBeforeLast(messages: MessageWithParts[]): boolean {
  for (let index = messages.length - 2; index >= 0; index -= 1) {
    const earlier = messages[index];
    if ((earlier.info as { role?: string }).role === "user") return false;
    if (earlier.parts.some((part) => part.type === "tool")) return true;
  }
  return false;
}

/** True while the only pending answer is short text that may still turn out to be narration. */
export function holdPendingAnswer(answer: MessageGroup[]): boolean {
  let text = "";
  for (const group of answer) {
    if (group.type !== "text" || group.part.type !== "text") return false;
    text += (group.part as { text?: string }).text ?? "";
  }
  return text.trim().length > 0 && !isLikelyAnswerText(text);
}

// ── Block model ────────────────────────────────────────────────────────────

export type DeepResearchReportSummaryBlock = {
  id: string;
  afterMessageId: string;
  path: string;
  summaryPath: string;
  displayPath: string;
  summary: string | null;
  loading: boolean;
  error: string | null;
};

export type ToolStepGroup = {
  id: string;
  parts: Part[];
  mode: ToolStepMode;
};

export type ToolStepsBlock = {
  type: "tool-steps";
  id: string;
  toolSteps: ToolStepGroup[];
  messageIds: string[];
  isUser: boolean;
};

export type ReportSummaryBlock = {
  type: "report-summary";
  summary: DeepResearchReportSummaryBlock;
  isUser: false;
};

export type MessageBlock = {
  type: "message";
  message: MessageWithParts;
  renderableParts: Part[];
  attachments: Array<{
    url: string;
    filename: string;
    mime: string;
  }>;
  groups: MessageGroup[];
  isUser: boolean;
  messageId: string;
};

export type MessageBlockItem = MessageBlock | ToolStepsBlock | ReportSummaryBlock;

function isToolStepsBlock(
  block: MessageBlockItem,
): block is ToolStepsBlock {
  return block.type === "tool-steps" && block.toolSteps.length > 0;
}

/** Text with the router's "Tool call rejected" notice removed, as the answer view shows it. */
function visibleNoteText(part: Part): string {
  return sanitizeToolRejectMessages(String((part as { text?: string }).text ?? ""))
    .replace(/\s+/g, " ")
    .trim();
}

/** A text-only assistant message that sits between Activity blocks and is narration, not the answer. */
function isContinuationNote(
  block: MessageBlockItem,
): block is MessageBlock {
  if (block.type !== "message" || block.isUser) return false;
  if (block.attachments.length > 0) return false;
  if (block.groups.length !== 1) return false;

  const [group] = block.groups;
  if (!group || group.type !== "text") return false;

  const text = visibleNoteText(group.part);
  if (!text) return false;

  // finish "tool-calls" means the model meant to keep going, so this is not the final reply.
  const finish = (block.message.info as { finish?: string }).finish;
  return finish === "tool-calls" || text.length <= 120;
}

export function getBlockMessageIds(block: MessageBlockItem): string[] {
  if (block.type === "tool-steps") return block.messageIds;
  if (block.type === "message") return [block.messageId];
  return [];
}

/** Builds one tool-steps block from a message's pre-answer groups; narration text rides inside as text parts. */
export function toolStepsWithNotes(
  toolSteps: MessageGroup[],
  messageId: string,
  isUser: boolean,
): ToolStepsBlock | null {
  const steps: ToolStepGroup[] = [];
  let pendingText: Part[] = [];

  for (const group of toolSteps) {
    if (group.type === "text") {
      if (visibleNoteText(group.part)) pendingText.push(group.part);
      continue;
    }
    steps.push({
      id: group.id,
      parts: [...pendingText, ...group.parts],
      mode: group.mode,
    });
    pendingText = [];
  }

  if (steps.length === 0) return null;
  if (pendingText.length > 0) {
    const last = steps[steps.length - 1];
    steps[steps.length - 1] = {
      ...last,
      parts: [...last.parts, ...pendingText],
    };
  }

  return {
    type: "tool-steps",
    id: steps[0].id,
    toolSteps: steps,
    messageIds: [messageId],
    isUser,
  };
}

export function isAssistantMessageStreaming(
  message: MessageWithParts,
): boolean {
  const info = message.info as {
    role?: string;
    time?: { completed?: number };
  };
  return info.role === "assistant" && !info.time?.completed;
}

/** Streaming blocks hold replacement part snapshots and cannot safely reuse a cached block. */
export function toolStepsContainStreamingAssistant(
  block: ToolStepsBlock,
  streamingAssistantMessageIds: ReadonlySet<string>,
): boolean {
  return block.messageIds.some((id) => streamingAssistantMessageIds.has(id));
}

export function shouldUseInnerTimelineScroll(
  isActiveStream: boolean,
  hasTaskChildSession: boolean,
): boolean {
  return !isActiveStream || hasTaskChildSession;
}

/** Deep-clone a block for use in a frozen display snapshot. */
export function deepCloneMessageBlock(
  block: MessageBlockItem,
): MessageBlockItem {
  try {
    return structuredClone(block);
  } catch {
    try {
      return JSON.parse(JSON.stringify(block)) as MessageBlockItem;
    } catch {
      // Cloning failed entirely. Fall back to the live block reference.
      return block;
    }
  }
}

// ── Stage 3: fuse tool-steps blocks across messages ────────────────────────

/**
 * Appends onto a tool-steps block without mutating it. `messageBlocks()` feeds
 * the merge pass blocks straight out of its level-1 render cache, and those
 * objects are still referenced by mounted `<For>` rows — mutating them would
 * both corrupt the cache and render stale, because a block is a plain object
 * and therefore not reactive.
 */
function concatToolStepsBlock(
  previous: ToolStepsBlock,
  toolSteps: ToolStepGroup[],
  messageIds: string[],
): ToolStepsBlock {
  return {
    ...previous,
    toolSteps: [...previous.toolSteps, ...toolSteps],
    messageIds: [...previous.messageIds, ...messageIds],
  };
}

/**
 * Fuses runs of adjacent tool-steps blocks into one block; text-only assistant
 * messages between two of them (a short sentence, or any text from a message
 * that finished with tool-calls) are carried into the next block as text parts.
 * Pure: input blocks are never mutated.
 */
export function mergeToolStepsBlocks(
  blocks: MessageBlockItem[],
): MessageBlockItem[] {
  const merged: MessageBlockItem[] = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const previous = merged[merged.length - 1];
    if (
      previous &&
      isToolStepsBlock(previous) &&
      isToolStepsBlock(block) &&
      previous.isUser === block.isUser
    ) {
      merged[merged.length - 1] = concatToolStepsBlock(
        previous,
        block.toolSteps,
        block.messageIds,
      );
      continue;
    }

    if (previous && isToolStepsBlock(previous) && isContinuationNote(block)) {
      const notes: MessageBlock[] = [];
      let end = index;
      while (end < blocks.length) {
        const candidate = blocks[end];
        if (!isContinuationNote(candidate) || candidate.isUser !== previous.isUser) break;
        notes.push(candidate);
        end += 1;
      }
      const following = blocks[end];
      if (
        following &&
        isToolStepsBlock(following) &&
        following.isUser === previous.isUser
      ) {
        const noteParts = notes.flatMap((noteBlock): Part[] => {
          const [noteGroup] = noteBlock.groups;
          return noteGroup.type === "text" ? [noteGroup.part] : [];
        });
        const [firstGroup, ...restGroups] = following.toolSteps;
        merged[merged.length - 1] = concatToolStepsBlock(
          previous,
          [
            { ...firstGroup, parts: [...noteParts, ...firstGroup.parts] },
            ...restGroups,
          ],
          [...notes.map((noteBlock) => noteBlock.messageId), ...following.messageIds],
        );
        index = end;
        continue;
      }
    }

    merged.push(block);
  }

  return merged;
}

// ── Render-cache fingerprints ──────────────────────────────────────────────

/**
 * Fingerprint of the *mutable* tool state that tool-steps classification
 * depends on.
 *
 * `groupMessageParts` labels a tool-steps group `exploration` or `standalone`
 * through `isExplorationToolPart`, which falls back to sniffing `state.output`
 * for the web-search prefix when the tool name is not a known exploration tool.
 * `sc_search_web` — the only live web-search tool — is absent from that name
 * list, so its group mode flips from `standalone` to `exploration` only once the
 * output lands. That flip changes no part count, so `MessageList`'s level-1
 * reuse gate needs this to notice it; keyed on part count alone it would serve a
 * permanently mis-grouped block.
 *
 * Tool output is delivered whole on completion rather than streamed, so each
 * part's `state.status` is a faithful and cheap stand-in for "output is final".
 * Hashing the status keeps the outputs themselves untouched — they run to tens
 * of kilobytes and would otherwise be re-scanned on every recompute.
 */
export function toolClassificationSignature(parts: Part[]): string {
  let signature = "";
  for (const part of parts) {
    if (part.type !== "tool") continue;
    const record = part as { id?: string; state?: { status?: unknown } };
    const status =
      typeof record.state?.status === "string" ? record.state.status : "";
    signature += `${record.id ?? ""}:${status};`;
  }
  return signature;
}

/**
 * `toolClassificationSignature` plus the message's part ids. The real user part
 * replaces the pending-message placeholder one-for-one, after a reply has already
 * made the message non-last, and its text can differ (an expanded skill).
 */
export function messageReuseSignature(parts: Part[]): string {
  return `${parts.map((part) => part.id).join("|")}#${toolClassificationSignature(parts)}`;
}

/**
 * Structural fingerprint of a tool-steps block.
 *
 * Two blocks with the same fingerprint render identically for the same store
 * state, so `messageBlocks()` can hand `<For>` the previous object and keep the
 * mounted row — and the Activity timeline's scroll offset — alive.
 *
 * Streamed part updates replace a `Part` object, so a cached block can retain
 * an old proxy and miss a completed task or task-thread content. Keyed full
 * refreshes instead patch matching parts in place, preserving their proxies and
 * allowing unchanged blocks to observe poll updates. The scroll-position cache
 * restores the Activity offset when a changed status deliberately rebuilds a
 * row. `renderKey` is folded in so a developerMode / showThinking
 * toggle can never serve a block built under the other setting.
 */
export function toolStepsSignature(
  block: ToolStepsBlock,
  renderKey: string,
): string {
  const items = block.toolSteps.map((group) => {
    const partIds = group.parts
      .map((part) => (part as { id?: string }).id || part.type)
      .join(",");
    return `s:${group.id}:${group.mode}:${partIds}:${toolClassificationSignature(group.parts)}`;
  });
  return `${renderKey}:${block.isUser ? "u" : "a"}:${block.messageIds.join("|")}#${items.join(";")}`;
}
