import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { appendOnlyRevealIndex, flushDurationMs, nextRevealLength } from "./typewriter";

type RevealEntry = {
  shown: number;
  lastTs?: number;
  flushDeadline?: number;
  visible: string;
  expiresAt?: number;
  cleanupTimer?: ReturnType<typeof setTimeout>;
  owner?: object;
};
const COMPLETED_KEEP_MS = 5_000;
const UNMOUNT_GRACE_MS = 2_000;
const REVEAL_SETTLE_MS = 200;
// The chat rebuilds a streaming message on every delta, remounting its view; this keeps the reveal across
// remounts, and for a few seconds after it finishes so a remount does not retype the reply.
const revealedByKey = new Map<string, RevealEntry>();
const activeReveals = new Set<object>();
let lastRevealEndedAt = 0;

/** True while any typewriter reveal is running or settling its final throttled paint. */
export function isTypewriterRevealActive(now = Date.now()): boolean {
  return activeReveals.size > 0 || (lastRevealEndedAt > 0 && now - lastRevealEndedAt < REVEAL_SETTLE_MS);
}

export type TypewriterScrollFollowState = {
  revealActive: boolean;
  isViewingLatest: boolean;
  initialAnchorPending: boolean;
  isUserMessagePinPending: boolean;
  autoPinActive: boolean;
  promptNavigationScrollActive: boolean;
  scrollAnimatorBusy: boolean;
  smoothScrollGuardActive: boolean;
  scrollbarDragActive: boolean;
  msSinceManualScroll: number;
  manualScrollWindowMs: number;
};

/** Follows content growth while a reveal drains, without pulling readers who scrolled away, are pinned, or are animating a jump. */
export function shouldFollowTypewriterResize(state: TypewriterScrollFollowState): boolean {
  return (
    state.revealActive &&
    state.isViewingLatest &&
    !state.initialAnchorPending &&
    !state.isUserMessagePinPending &&
    !state.autoPinActive &&
    !state.promptNavigationScrollActive &&
    !state.scrollAnimatorBusy &&
    !state.smoothScrollGuardActive &&
    !state.scrollbarDragActive &&
    state.msSinceManualScroll >= state.manualScrollWindowMs
  );
}

const clearExpiry = (entry: RevealEntry) => {
  if (entry.cleanupTimer !== undefined) {
    clearTimeout(entry.cleanupTimer);
    entry.cleanupTimer = undefined;
  }
  entry.expiresAt = undefined;
};

const scheduleExpiry = (k: string, entry: RevealEntry, ms: number) => {
  clearExpiry(entry);
  entry.expiresAt = Date.now() + ms;
  entry.cleanupTimer = setTimeout(() => {
    entry.cleanupTimer = undefined;
    if (revealedByKey.get(k) === entry && entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      revealedByKey.delete(k);
    }
  }, ms + 50);
};

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/**
 * Reveals `text` at an even pace while `streaming()` is true, then drains the rest quickly.
 * With a `key`, the reveal resumes across remounts and a streaming reply starts from its first
 * character, as does a `fresh` reply that finished just before it mounted. Other text shows at
 * once, as does everything under `prefers-reduced-motion`.
 */
export function useTypewriterText(
  text: () => string,
  streaming: () => boolean,
  key?: () => string,
  fresh?: () => boolean,
): () => string {
  const instance = {};
  const keyAtMount = key ? untrack(key) : "";
  const lengthAtMount = untrack(text).length;
  const stored = keyAtMount ? revealedByKey.get(keyAtMount) : undefined;
  const expired = stored !== undefined && stored.expiresAt !== undefined && Date.now() >= stored.expiresAt;
  if (expired && keyAtMount) {
    clearExpiry(stored);
    revealedByKey.delete(keyAtMount);
  }
  const remembered = expired ? undefined : stored;
  const startHidden = Boolean(keyAtMount) && (untrack(streaming) || Boolean(fresh && untrack(fresh)));
  const initial = prefersReducedMotion()
    ? lengthAtMount
    : Math.min(lengthAtMount, remembered?.shown ?? (startHidden ? 0 : lengthAtMount));
  if (remembered) {
    remembered.owner = instance;
    if (untrack(streaming) || initial < lengthAtMount) clearExpiry(remembered);
  }
  const [shown, setShown] = createSignal(initial);
  let revealing = initial < lengthAtMount;
  if (revealing) activeReveals.add(instance);
  let frame: number | undefined;
  let lastTs = revealing ? remembered?.lastTs : undefined;
  let flushDeadline = revealing ? remembered?.flushDeadline : undefined;
  let lastVisible = remembered?.visible ?? "";

  const setActiveReveal = (active: boolean, settled = false) => {
    if (active) {
      activeReveals.add(instance);
      return;
    }
    if (activeReveals.delete(instance) && settled) {
      lastRevealEndedAt = Date.now();
    }
  };

  const commit = (value: number, finished: boolean) => {
    setShown(value);
    const k = key ? untrack(key) : "";
    if (!k) return;
    const entry = revealedByKey.get(k);
    if (finished) {
      // Only replies that were revealed leave a record; history shown at once does not.
      if (!entry) return;
      entry.shown = value;
      entry.lastTs = undefined;
      entry.flushDeadline = undefined;
      entry.owner = instance;
      scheduleExpiry(k, entry, COMPLETED_KEEP_MS);
      return;
    }
    if (entry) {
      entry.shown = value;
      entry.lastTs = lastTs;
      entry.flushDeadline = flushDeadline;
      entry.owner = instance;
      clearExpiry(entry);
    } else {
      revealedByKey.set(k, { shown: value, lastTs, flushDeadline, visible: lastVisible, owner: instance });
    }
  };

  const stop = () => {
    if (frame === undefined) return;
    cancelAnimationFrame(frame);
    frame = undefined;
  };

  const start = () => {
    revealing = true;
    setActiveReveal(true);
    lastTs ??= performance.now();
    if (!untrack(streaming)) {
      flushDeadline ??= lastTs + flushDurationMs(untrack(text).length - untrack(shown));
    }
    commit(untrack(shown), false);
    frame = requestAnimationFrame(tick);
  };

  const tick = (ts: number) => {
    frame = undefined;
    const target = text().length;
    const live = streaming();
    const previousTs = lastTs ?? ts;
    if (live) flushDeadline = undefined;
    else flushDeadline ??= previousTs + flushDurationMs(target - shown());
    const next = nextRevealLength({
      shown: shown(),
      target,
      dtMs: ts - previousTs,
      drainLeftMs: flushDeadline === undefined ? undefined : flushDeadline - previousTs,
    });
    revealing = next < target;
    setActiveReveal(revealing, !revealing);
    lastTs = revealing ? ts : undefined;
    commit(next, !revealing && !live);
    if (revealing) frame = requestAnimationFrame(tick);
  };

  createEffect(() => {
    const length = text().length;
    const live = streaming();
    if (prefersReducedMotion() || (!live && !revealing)) {
      stop();
      revealing = false;
      setActiveReveal(false, true);
      lastTs = undefined;
      flushDeadline = undefined;
      commit(length, !live);
      return;
    }
    const current = untrack(shown);
    if (length < current) commit(length, false);
    if (length > current && frame === undefined) start();
  });

  onCleanup(() => {
    stop();
    setActiveReveal(false);
    const k = key ? untrack(key) : keyAtMount;
    const entry = k ? revealedByKey.get(k) : undefined;
    if (!entry || entry.owner !== instance) return;
    entry.owner = undefined;
    if (entry.expiresAt === undefined) scheduleExpiry(k, entry, UNMOUNT_GRACE_MS);
  });

  return createMemo(() => {
    const value = text();
    const end = appendOnlyRevealIndex(value, shown(), lastVisible);
    const visible = end >= value.length ? value : value.slice(0, end);
    lastVisible = visible;
    const k = key ? untrack(key) : keyAtMount;
    const entry = k ? revealedByKey.get(k) : undefined;
    if (entry) entry.visible = visible;
    return visible;
  });
}
