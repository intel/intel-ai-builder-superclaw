const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})/;

/** A fence closes only on the same character, at least as long as its opener, with no info string. */
function endsInsideFence(text: string): boolean {
  let open: string | undefined;
  for (const [, fence, rest] of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)/gm)) {
    if (open === undefined) open = fence;
    else if (fence[0] === open[0] && fence.length >= open.length && rest.trim() === "") open = undefined;
  }
  return open !== undefined;
}

/**
 * Makes a half-revealed Markdown prefix render like its finished form, so emphasis, links
 * and tables do not flip between literal syntax and formatted output while text is revealed.
 * Only the current paragraph is touched. An unclosed code fence needs nothing: Markdown runs it to the end.
 */
export function stabilizeStreamingMarkdown(text: string): string {
  if (endsInsideFence(text)) return text;
  const lineStart = text.lastIndexOf("\n") + 1;
  const lastLine = text.slice(lineStart);
  // A closing fence without a trailing newline must not be trimmed by inline backtick repair.
  if (FENCE_LINE.test(lastLine)) return text;
  // Hold a partial pipe row and any lone header row until its delimiter row is complete.
  if (/^\s*\|/.test(lastLine)) return stripPendingTableHeader(text.slice(0, lineStart));
  if (/^\s*$/.test(lastLine) && lineStart > 0) {
    const head = text.slice(0, lineStart);
    const stripped = stripPendingTableHeader(head);
    if (stripped !== head) return stripped;
  }
  const paragraphStart = paragraphStartOf(text, lineStart);
  const paragraph = text.slice(paragraphStart);
  const maskedForLinks = mask(paragraph).replace(/`[^`]*$/, (span) => "\0".repeat(span.length));
  const linkCut = maskedForLinks.search(/!?\[[^\]\n]*(?:\](?:\([^)\s]*)?)?$/);
  return text.slice(0, paragraphStart) + closeInline(linkCut === -1 ? paragraph : paragraph.slice(0, linkCut));
}

function stripPendingTableHeader(prefix: string): string {
  if (!prefix.endsWith("\n")) return prefix;
  const prevEnd = prefix.length - 1;
  const prevStart = prefix.lastIndexOf("\n", prevEnd - 1) + 1;
  if (!/^\s*\|/.test(prefix.slice(prevStart, prevEnd))) return prefix;
  if (prevStart > 0) {
    const beforeEnd = prevStart - 1;
    const beforeStart = prefix.lastIndexOf("\n", beforeEnd - 1) + 1;
    if (/^\s*\|/.test(prefix.slice(beforeStart, beforeEnd))) return prefix;
  }
  return prefix.slice(0, prevStart);
}

function paragraphStartOf(text: string, lineStart: number): number {
  let start = lineStart;
  while (start > 0) {
    const previousEnd = start - 1;
    const previousStart = text.lastIndexOf("\n", previousEnd - 1) + 1;
    const line = text.slice(previousStart, previousEnd);
    if (line.trim() === "" || FENCE_LINE.test(line)) break;
    start = previousStart;
  }
  return start;
}

/** Same-length copy where escaped characters and complete inline code spans cannot be mistaken for syntax. */
function mask(value: string): string {
  return value
    .replace(/\\[\\`*_[\]()]/g, "\0\0")
    .replace(/`[^`]*`/g, (span) => "\0".repeat(span.length));
}

const countOf = (value: string, pattern: RegExp) => value.match(pattern)?.length ?? 0;

function closeInline(paragraph: string): string {
  let next = paragraph;
  if (mask(next).includes("`")) next = next.endsWith("`") ? next.slice(0, -1) : `${next}\``;
  if (countOf(mask(next), /\*\*/g) % 2 === 1) {
    const trimmed = next.trimEnd();
    const trail = next.slice(trimmed.length);
    const withoutStars = trimmed.replace(/\*+$/, "");
    const core = withoutStars.trimEnd();
    const coreNoStars = core.replace(/\*+$/, "");
    if (countOf(mask(withoutStars), /\*\*/g) % 2 === 0) {
      next = withoutStars;
    } else if (countOf(mask(coreNoStars), /\*\*/g) % 2 === 0) {
      next = coreNoStars;
    } else {
      next = `${core}**${withoutStars.slice(core.length)}${trail}`;
    }
  }
  return next;
}
