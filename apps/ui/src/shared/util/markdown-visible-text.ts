import { marked } from "marked";

/** The text a reader sees once markdown is rendered, for matching a search query against rendered prose. */
export function markdownVisibleText(text: string): string {
  let html: string | Promise<string>;
  try {
    html = marked.parse(text, { async: false });
  } catch {
    return text;
  }
  if (typeof html !== "string") return text;
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
