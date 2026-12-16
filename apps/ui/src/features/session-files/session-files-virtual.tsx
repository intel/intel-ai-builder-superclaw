import { For, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { createVirtualizer } from "@tanstack/solid-virtual";

/** An expanded list renders rows on demand past this size. */
export const VIRTUALIZE_AT = 200;

/** Moves focus between file rows with the arrow keys. */
export function focusSiblingRow(container: HTMLElement | undefined, event: KeyboardEvent): void {
  if (!container || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
  const rows = [...container.querySelectorAll<HTMLElement>("[data-file-row]")];
  if (!rows.length) return;
  const current = rows.findIndex((row) => row === document.activeElement || row.contains(document.activeElement));
  const next = event.key === "ArrowDown" ? Math.min(rows.length - 1, current + 1) : Math.max(0, current - 1);
  event.preventDefault();
  rows[current === -1 ? 0 : next]?.focus();
}

/** Focuses the row for `path`, when it is rendered. */
/** False when the row is not rendered, such as one past a collapsed group's cap. */
export function focusRow(container: HTMLElement | undefined, path: string): boolean {
  const rows = container ? [...container.querySelectorAll<HTMLElement>("[data-file-row]")] : [];
  const row = rows.find((candidate) => candidate.dataset.path === path);
  row?.focus();
  return Boolean(row);
}

export function VirtualRows<T>(props: {
  items: readonly T[];
  scrollElement: () => HTMLElement | undefined;
  children: (item: T) => JSX.Element;
}) {
  let container: HTMLDivElement | undefined;
  const [margin, setMargin] = createSignal(0);
  const virtualizer = createVirtualizer<HTMLElement, HTMLDivElement>({
    get count() {
      return props.items.length;
    },
    getScrollElement: () => props.scrollElement() ?? null,
    estimateSize: () => 32,
    overscan: 12,
    get scrollMargin() {
      return margin();
    },
  });
  onMount(() => {
    const scroller = props.scrollElement();
    if (!container || !scroller) return;
    const measure = () => setMargin(container?.offsetTop ?? 0);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.firstElementChild ?? scroller);
    onCleanup(() => observer.disconnect());
  });
  return (
    <div ref={container} class="relative" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      <For each={virtualizer.getVirtualItems()}>
        {(virtual) => (
          <div
            data-index={virtual.index}
            ref={(element) => queueMicrotask(() => virtualizer.measureElement(element))}
            class="absolute left-0 right-0"
            style={{ transform: `translateY(${virtual.start - margin()}px)` }}
          >
            {props.children(props.items[virtual.index] as T)}
          </div>
        )}
      </For>
    </div>
  );
}
