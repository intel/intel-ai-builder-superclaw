/** Pacing for the streamed-reply typewriter effect. Pure: no DOM, no Solid. */

export const TYPEWRITER_BASE_CPS = 60;
export const TYPEWRITER_MAX_LAG_MS = 1000;
export const TYPEWRITER_CATCH_UP_MS = 1500;
export const TYPEWRITER_FLUSH_MS = 150;
export const TYPEWRITER_DRAIN_CPS = 120;
export const TYPEWRITER_MAX_FLUSH_MS = 1500;
const FRESH_REPLY_WINDOW_MS = 3_000;

/**
 * True when the latest assistant reply completed moments ago (for a new chat's first turn
 * when the reply finishes before the view mounts). An unset `completed` timestamp is never
 * treated as fresh or live here, so an idle crashed/stopped session stays settled.
 */
export function isFreshCompletedReply(
  time: { completed?: number } | undefined,
  now: number,
): boolean {
  const completed = time?.completed;
  return typeof completed === "number" && now - completed < FRESH_REPLY_WINDOW_MS;
}

/** Time to finish the queued text once the turn ends: twice the base pace, never a jump, never long. */
export function flushDurationMs(backlog: number): number {
  const ms = (Math.max(0, backlog) * 1000) / TYPEWRITER_DRAIN_CPS;
  return Math.min(TYPEWRITER_MAX_FLUSH_MS, Math.max(TYPEWRITER_FLUSH_MS, ms));
}

export type RevealStep = {
  /** Characters already shown; may be fractional. */
  shown: number;
  /** Characters that have arrived. */
  target: number;
  /** Time since the previous step. */
  dtMs: number;
  /** Set once the turn has ended: time left to show the rest. */
  drainLeftMs?: number;
};

/**
 * Next reveal length. While live: the base pace, plus a catch-up that grows smoothly with the
 * backlog beyond `TYPEWRITER_MAX_LAG_MS` of text, so chunk size never makes the speed jump.
 */
export function nextRevealLength(step: RevealStep): number {
  const { shown, target, dtMs, drainLeftMs } = step;
  if (shown >= target) return target;
  if (dtMs <= 0) return shown;
  const backlog = target - shown;
  if (drainLeftMs !== undefined) {
    if (dtMs >= drainLeftMs) return target;
    const charsPerMs = Math.max(TYPEWRITER_BASE_CPS / 1000, backlog / drainLeftMs);
    return Math.min(target, shown + charsPerMs * dtMs);
  }
  const allowedLag = (TYPEWRITER_BASE_CPS * TYPEWRITER_MAX_LAG_MS) / 1000;
  const cps = TYPEWRITER_BASE_CPS + (Math.max(0, backlog - allowedLag) * 1000) / TYPEWRITER_CATCH_UP_MS;
  return Math.min(target, shown + (cps * dtMs) / 1000);
}

const MAX_WORD_HOLD = 16;
const isSpace = (char: string) => /\s/.test(char);

/**
 * Slice index for a fractional reveal length: never splits a surrogate pair, and ends on a word
 * boundary when one is near, so words appear whole. Text without spaces is cut as is.
 */
export function revealIndex(text: string, shown: number): number {
  let index = Math.floor(shown);
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const unit = text.charCodeAt(index - 1);
  if (unit >= 0xd800 && unit <= 0xdbff) index += 1;
  if (index >= text.length || isSpace(text[index]) || isSpace(text[index - 1])) return index;
  for (let end = index - 1; end > 0 && end >= index - MAX_WORD_HOLD; end -= 1) {
    if (isSpace(text[end - 1])) return end;
  }
  return index;
}

/** `revealIndex`, but never behind `lastVisible` while the text only grew, so shown text is never retracted. */
export function appendOnlyRevealIndex(text: string, shown: number, lastVisible: string): number {
  const end = revealIndex(text, shown);
  return end < lastVisible.length && text.startsWith(lastVisible) ? lastVisible.length : end;
}
