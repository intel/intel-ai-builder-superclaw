/**
 * Session run controls: the imperative actions a user takes against a run that
 * is already in flight or already finished — stop it, retry the last prompt,
 * compact the context, or resend an edited message. They share the selected
 * session, its model and the message list, so they move as one controller
 * rather than five loose functions.
 *
 * Everything reactive is injected. `App()` declares these accessors at widely
 * separated points in its body, so the factory call has to sit below the last
 * of them; the bodies only read an accessor when the user invokes them.
 */
import type { Accessor, Setter } from "solid-js";
import type { Session } from "@opencode-ai/sdk/v2/client";
import { isUserVisiblePart } from "~/shared/util/part-visibility";
import { attachmentLocalPath, attachmentsForParts, rewriteRetryAttachmentPaths, selectedFileAttachment } from "./components/session/message-attachments";

import {
  abortSession as abortSessionTyped,
  abortSessionSafe,
  compactSession as compactSessionTyped,
  revertSession,
  unrevertSession,
} from "./lib/opencode-session";
import { finishPerf, perfNow, recordPerfLog } from "./lib/perf-log";
import { safeStringify } from "./utils";
import { messageIdFromInfo } from "./app.synthetic-messages";
import {
  PENDING_USER_MESSAGE_PREFIX,
  SYNTHETIC_SESSION_CLASSIFIER_USER_MESSAGE_PREFIX,
} from "./types";
import type {
  Client,
  ComposerAttachment,
  ComposerDraft,
  ComposerPart,
  MessageWithParts,
  ModelRef,
  SessionClassifierUserTurn,
} from "./types";

export type SendPrompt = (
  draft?: ComposerDraft,
  options?: {
    validateAutoRoutedAgent?: (
      agent: string,
      turnFiles?: readonly string[],
      carried?: boolean,
    ) => Promise<boolean> | boolean;
    onAccepted?: () => void;
    submittedAt?: number;
    optimisticUserMessage?: boolean;
    rethrowOnError?: boolean;
    bindDispatchContext?: boolean;
    hasPersistedAttachments?: boolean;
  },
) => Promise<boolean | undefined>;

export type SessionRunControlsDeps = {
  appendSessionCompactTurn: (
    sessionID: string,
    afterMessageID: string | null,
  ) => void;
  activeWorkspaceId: Accessor<string | null>;
  autoCompactContext: Accessor<boolean>;
  autoCompactingSessionId: Accessor<string | null>;
  client: Accessor<Client | null>;
  developerMode: Accessor<boolean>;
  getSessionById: (sessionID: string) => Session | undefined;
  messages: Accessor<MessageWithParts[]>;
  modelVariant: Accessor<string | null>;
  selectedSession: Accessor<Session | null>;
  selectedSessionId: Accessor<string | null>;
  selectedSessionModel: Accessor<ModelRef>;
  sendPrompt: SendPrompt;
  sessionStore: {
    clearPendingUserMessage: (sessionID: string, messageID: string) => void;
    removeSessionClassifierTurnsByAfterMessageID: (
      sessionID: string,
      messageID: string,
    ) => void;
  };
  setAutoCompactingSessionId: Setter<string | null>;
  setMessages: (next: MessageWithParts[]) => void;
  setSessionClassifierUserTurnsById: Setter<
    Record<string, SessionClassifierUserTurn[]>
  >;
  upsertLocalSession: (next: Session | null | undefined) => void;
  visibleMessages: Accessor<MessageWithParts[]>;
  workspaceSdkDir: Accessor<string>;
};

export const createSessionRunControls = (deps: SessionRunControlsDeps) => {
  // `deps` is a plain object of accessors built once by `App()`, not a Solid
  // props proxy, so destructuring it copies function references without
  // collapsing any reactivity — and keeps the bodies below byte-identical to
  // the ones that lived in `App()`.
  const {
    activeWorkspaceId,
    appendSessionCompactTurn,
    autoCompactContext,
    autoCompactingSessionId,
    client,
    developerMode,
    getSessionById,
    messages,
    modelVariant,
    selectedSession,
    selectedSessionId,
    selectedSessionModel,
    sendPrompt,
    sessionStore,
    setAutoCompactingSessionId,
    setMessages,
    setSessionClassifierUserTurnsById,
    upsertLocalSession,
    visibleMessages,
    workspaceSdkDir,
  } = deps;

  async function abortSession(sessionID?: string) {
    const c = client();
    if (!c) return;
    const id = (sessionID ?? selectedSessionId() ?? "").trim();
    if (!id) return;
    // OpenCode exposes session.abort which interrupts the active prompt/run.
    // We intentionally don't mutate global busy state here; the SessionView
    // provides local UX (button disabled + toast) for cancellation.
    await abortSessionTyped(c, id);
  }

  async function compactCurrentSession(
    sessionIdOverride?: string,
    options?: { marker?: "visible" | "none" },
  ) {
    const c = client();
    if (!c) {
      throw new Error("Not connected to a server");
    }

    const sessionID = (sessionIdOverride ?? selectedSessionId() ?? "").trim();
    if (!sessionID) {
      throw new Error("Select a session before compacting.");
    }

    const visible = messages();
    if (!visible.length) {
      throw new Error("Nothing to compact yet.");
    }
    const transcript = visibleMessages();
    const anchorMessageID =
      transcript.length > 0
        ? messageIdFromInfo(transcript[transcript.length - 1]) || null
        : null;

    const model = selectedSessionModel();
    const startedAt = perfNow();
    const modelLabel = `${model.providerID}/${model.modelID}`;
    recordPerfLog(developerMode(), "session.compact", "start", {
      sessionID,
      messageCount: visible.length,
      model: modelLabel,
      variant: modelVariant() ?? null,
    });

    try {
      await compactSessionTyped(c, sessionID, model, {
        directory: workspaceSdkDir() || undefined,
      });
      if (options?.marker !== "none") {
        appendSessionCompactTurn(sessionID, anchorMessageID);
      }
      finishPerf(developerMode(), "session.compact", "done", startedAt, {
        sessionID,
        messageCount: visible.length,
        model: modelLabel,
      });
    } catch (error) {
      finishPerf(developerMode(), "session.compact", "error", startedAt, {
        sessionID,
        messageCount: visible.length,
        model: modelLabel,
        error: error instanceof Error ? error.message : safeStringify(error),
      });
      throw error;
    }
  }

  const triggerAutoCompaction = async (sessionID: string) => {
    if (!autoCompactContext()) return;
    if (autoCompactingSessionId() === sessionID) return;

    setAutoCompactingSessionId(sessionID);
    try {
      await compactCurrentSession(sessionID, { marker: "none" });
    } catch {
      // ignore auto-compaction failures; manual compact remains available
    } finally {
      setAutoCompactingSessionId((current) =>
        current === sessionID ? null : current,
      );
    }
  };

  // Edit a previously-sent user message in place. When called for a retry (same text,
  // not an actual edit), pass `optimisticHide: false` to keep the user message and
  // stale assistant reply on screen until the real revert lands.
  async function submitEditedUserMessage(
    messageID: string,
    text: string,
    options?: { optimisticHide?: boolean; retryOriginal?: boolean; retryAttachmentPaths?: ReadonlyMap<string, string> },
  ) {
    const optimisticHide = options?.optimisticHide ?? true;
    const c = client();
    const sessionID = (selectedSessionId() ?? "").trim();
    if (!c || !sessionID) return;
    const workspaceDir = workspaceSdkDir();
    const workspaceId = activeWorkspaceId();
    const sameWorkspace = () => activeWorkspaceId() === workspaceId && workspaceSdkDir() === workspaceDir;

    const trimmed = text.trim();
    if (!trimmed && !options?.retryOriginal) return;

    const isPendingUserMessage = messageID.startsWith(
      PENDING_USER_MESSAGE_PREFIX,
    );
    const isSyntheticClassifierTurn =
      messageID.startsWith(SYNTHETIC_SESSION_CLASSIFIER_USER_MESSAGE_PREFIX) ||
      isPendingUserMessage;

    const targetMessage = (isSyntheticClassifierTurn ? visibleMessages() : messages()).find(
      (message) => messageIdFromInfo(message) === messageID,
    );
    let promptParts: ComposerPart[] = [{ type: "text", text: trimmed }];
    let promptText = trimmed;

    // Guard: this resubmit path is text-only; reject messages with attachments/files.
    if (!isSyntheticClassifierTurn || options?.retryOriginal) {
      const hasNonTextParts = targetMessage?.parts.some(
        (part) =>
          part.type !== "text" &&
          !(options?.retryOriginal && part.type === "file") &&
          part.type !== "step-start" &&
          part.type !== "step-finish",
      );
      if (hasNonTextParts) {
        throw new Error(
          options?.retryOriginal
            ? "This attachment cannot be recovered for retry. Please attach it again."
            : "This message includes attachments and can't be edited yet.",
        );
      }
      if (options?.retryOriginal) {
        if (!targetMessage) throw new Error("The original message is no longer available.");
        const textParts = targetMessage.parts.filter(
          (part): part is Extract<MessageWithParts["parts"][number], { type: "text" }> =>
            part.type === "text" && isUserVisiblePart(part, { isUserMessage: true }),
        );
        const retryText = (value: string) => options.retryAttachmentPaths
          ? rewriteRetryAttachmentPaths(value, options.retryAttachmentPaths, workspaceDir)
          : value;
        promptParts = textParts.map((part) => ({ type: "text", text: retryText(part.text) }));
        promptText = retryText(textParts.find((part) => part.text.trim())?.text ?? "");
        const selectedPaths = new Set(
          attachmentsForParts(textParts, workspaceDir).map((attachment) => attachmentLocalPath(attachment)),
        );
        const inlineAttachments = attachmentsForParts(targetMessage.parts, workspaceDir);
        const inlineNames = new Set<string>();
        for (const part of targetMessage.parts) {
          if (part.type !== "file") continue;
          const selected = selectedFileAttachment(part);
          if (!selected) {
            const name = (part.filename ?? "").toLowerCase();
            if (inlineNames.has(name)) throw new Error("These attachments cannot be matched reliably. Please attach them again.");
            inlineNames.add(name);
          }
          const inlineIndex = inlineAttachments.findIndex((attachment) => attachment.url === part.url);
          const attachment = selected ?? (inlineIndex >= 0 ? inlineAttachments.splice(inlineIndex, 1)[0] : null);
          const path = attachment && attachmentLocalPath(attachment);
          if (!path) throw new Error("This attachment cannot be recovered for retry. Please attach it again.");
          if (!selectedPaths.has(path)) {
            const annotation = `[Selected file: ${options.retryAttachmentPaths?.get(path) ?? path}]`;
            promptParts.push({ type: "text", text: annotation });
            if (!promptText.trim()) promptText = annotation;
            selectedPaths.add(path);
          }
        }
        if (!promptText.trim()) throw new Error("The original prompt is no longer available.");
      }
    }

    // Snapshot so we can roll back if the resend fails.
    const originalSession = selectedSession();
    const priorRevertMessageID = originalSession?.revert?.messageID;
    const restoreLocalRevert = () => {
      if (!sameWorkspace()) return;
      const current = getSessionById(sessionID);
      if (current) {
        upsertLocalSession({
          ...current,
          revert: priorRevertMessageID ? { messageID: priorRevertMessageID } : undefined,
        } as Session);
      }
    };
    const replacedMessageIDs = new Set(
      messages()
        .map(messageIdFromInfo)
        .filter((id) => Boolean(id) && id >= messageID),
    );

    // Optimistically hide the edited message (and everything after it, including the
    // stale assistant response) the instant the edit is confirmed — synchronously,
    // before any network round-trip. Without this, the old assistant answer stays
    // on screen for the duration of the abort+revert calls and then vanishes abruptly
    // once the real revert lands, producing a visible flicker.
    if (!isSyntheticClassifierTurn && optimisticHide) {
      const currentSession = selectedSession();
      if (currentSession && currentSession.id === sessionID) {
        upsertLocalSession({
          ...currentSession,
          revert: { messageID },
        } as Session);
      }
    }

    await abortSessionSafe(c, sessionID);

    if (selectedSessionId() !== sessionID || !sameWorkspace()) {
      if (!isSyntheticClassifierTurn && optimisticHide && originalSession?.id === sessionID) {
        restoreLocalRevert();
      }
      throw new Error("Session changed. Return to the original session and try again.");
    }

    // Synthetic classifier user turns (greetings intercepted by the intent classifier)
    // never reached the OpenCode backend, so there is nothing to revert on the backend.
    let didBackendRevert = false;
    if (!isSyntheticClassifierTurn) {
      try {
        const next = await revertSession(c, sessionID, messageID);
        if (sameWorkspace()) upsertLocalSession(next);
        didBackendRevert = true;
      } catch (error) {
        // Restore the optimistic revert marker to its previous state before re-throwing.
        restoreLocalRevert();
        throw error;
      }
    }

    try {
      if (selectedSessionId() !== sessionID || !sameWorkspace()) {
        throw new Error("Session changed. Return to the original session and try again.");
      }
      const result = await sendPrompt(
        {
          mode: "prompt",
          parts: promptParts,
          attachments: [] as ComposerAttachment[],
          text: promptText,
        },
        {
          rethrowOnError: true,
          optimisticUserMessage: false,
          bindDispatchContext: true,
          hasPersistedAttachments: Boolean(options?.retryOriginal && targetMessage && attachmentsForParts(targetMessage.parts, workspaceDir).length),
        },
      );
      if (result === false) {
        throw new Error("The edited message could not be sent.");
      }

      if (isPendingUserMessage) {
        sessionStore.clearPendingUserMessage(sessionID, messageID);
      }

      // Drop the original synthetic user/classifier turns as soon as the resend lands successfully, even if the classifier intercepted the new text and didn't dispatch to the backend.
      if (isSyntheticClassifierTurn) {
        setSessionClassifierUserTurnsById((current) => {
          const existing = current[sessionID];
          if (!existing) return current;
          const filtered = existing.filter((turn) => turn.id !== messageID);
          if (filtered.length === existing.length) return current;
          return { ...current, [sessionID]: filtered };
        });

        sessionStore.removeSessionClassifierTurnsByAfterMessageID(
          sessionID,
          messageID,
        );
      }

      // Keep the revert marker. The new message (and its assistant reply) has a fresher ID than the revert boundary.
      if (result !== true) {
        return;
      }

      if (selectedSessionId() === sessionID && sameWorkspace()) {
        setMessages(
          messages().filter(
            (message) => !replacedMessageIDs.has(messageIdFromInfo(message)),
          ),
        );
      }

      // The new message (and its assistant reply) has a fresher ID than the revert boundary.
      // Sending a new prompt supersedes the reverted branch for good, so drop the local revert marker now.
      const current = selectedSession();
      if (sameWorkspace() && current && current.id === sessionID && current.revert) {
        upsertLocalSession({ ...current, revert: undefined } as Session);
      }
    } catch (error) {
      // Roll back so the transcript reflects reality rather than a half-applied edit.
      if (didBackendRevert) {
        try {
          if (priorRevertMessageID) {
            // Restore to the pre-edit revert boundary
            const restored = await revertSession(
              c,
              sessionID,
              priorRevertMessageID,
            );
            if (sameWorkspace()) upsertLocalSession(restored);
          } else {
            const restored = await unrevertSession(c, sessionID);
            if (sameWorkspace()) upsertLocalSession(restored);
          }
        } catch {
          const reason = error instanceof Error ? error.message : safeStringify(error);
          throw new Error(`${reason} The original session could not be restored. Refresh it before trying again.`);
        }
      } else {
        restoreLocalRevert();
      }
      throw error;
    }
  }

  return {
    abortSession,
    compactCurrentSession,
    submitEditedUserMessage,
    triggerAutoCompaction,
  };
};
