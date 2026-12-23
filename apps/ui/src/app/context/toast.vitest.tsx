import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ToastProvider, useToast, type ToastApi } from "./toast";

let api: ToastApi;

function Capture() {
  api = useToast();
  return null;
}

function mount() {
  return render(() => (
    <ToastProvider>
      <Capture />
    </ToastProvider>
  ));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ToastProvider", () => {
  test("shows a toast and auto-dismisses after the default 4s", () => {
    mount();
    api.show({ title: "Saved", tone: "success" });
    expect(screen.getByText("Saved")).toBeTruthy();

    vi.advanceTimersByTime(3999);
    expect(screen.queryByText("Saved")).toBeTruthy();
    vi.advanceTimersByTime(1);
    expect(screen.queryByText("Saved")).toBeNull();
  });

  test("honours a custom durationMs", () => {
    mount();
    api.show({ title: "Slow", tone: "info", durationMs: 15000 });
    vi.advanceTimersByTime(14999);
    expect(screen.queryByText("Slow")).toBeTruthy();
    vi.advanceTimersByTime(1);
    expect(screen.queryByText("Slow")).toBeNull();
  });

  test("hovering pauses dismissal; leaving restarts it", () => {
    const { container } = mount();
    api.show({ title: "Hover me", tone: "info" });
    const stack = container.querySelector("div.fixed") as HTMLElement;

    fireEvent.mouseEnter(stack);
    vi.advanceTimersByTime(60000);
    expect(screen.queryByText("Hover me")).toBeTruthy();

    fireEvent.mouseLeave(stack);
    vi.advanceTimersByTime(4000);
    expect(screen.queryByText("Hover me")).toBeNull();
  });

  test("a toast that returns to the stack resumes its progress line", () => {
    mount();
    api.show({ title: "Old", tone: "info", durationMs: 10000 });
    vi.advanceTimersByTime(3000);
    const newer = [1, 2, 3, 4].map((n) =>
      api.show({ title: `New ${n}`, tone: "info", durationMs: 10000 }),
    );
    expect(screen.queryByText("Old")).toBeNull();

    api.dismiss(newer[3]);
    const line = screen.getByText("Old").closest("div.relative, div.absolute")?.querySelector("span.animate-toast-progress") as HTMLElement;
    expect(line.style.animationDelay).toBe("-3000ms");
  });

  test("leaving resumes with the time that was left", () => {
    const { container } = mount();
    api.show({ title: "Partial", tone: "info" });
    const stack = container.querySelector("div.fixed") as HTMLElement;
    vi.advanceTimersByTime(3000);
    fireEvent.mouseEnter(stack);
    fireEvent.mouseLeave(stack);
    vi.advanceTimersByTime(999);
    expect(screen.queryByText("Partial")).toBeTruthy();
    vi.advanceTimersByTime(1);
    expect(screen.queryByText("Partial")).toBeNull();
  });

  test("an error toast is announced as an alert", () => {
    mount();
    api.show({ title: "Broken", tone: "error" });
    api.show({ title: "Fine", tone: "info" });
    expect(screen.getByRole("alert").textContent).toContain("Broken");
    expect(screen.getByRole("status").textContent).toContain("Fine");
  });

  test("a toast queued beyond the visible stack does not expire before it is shown", () => {
    mount();
    for (let i = 0; i < 6; i++) api.show({ title: `T${i}`, tone: "info" });
    vi.advanceTimersByTime(4000);
    expect(screen.queryByText("T5")).toBeNull();
    expect(screen.queryByText("T0")).toBeTruthy();
    vi.advanceTimersByTime(3999);
    expect(screen.queryByText("T0")).toBeTruthy();
    vi.advanceTimersByTime(1);
    expect(screen.queryByText("T0")).toBeNull();
  });

  test("keyboard focus inside the stack pauses dismissal until focus leaves", () => {
    mount();
    api.show({ title: "Focus me", tone: "info", actionLabel: "Act" });
    const button = screen.getByText("Act");
    fireEvent.focusIn(button);
    vi.advanceTimersByTime(60000);
    expect(screen.queryByText("Focus me")).toBeTruthy();
    fireEvent.focusOut(button, { relatedTarget: document.body });
    vi.advanceTimersByTime(4000);
    expect(screen.queryByText("Focus me")).toBeNull();
  });

  test("dismissing the focused toast releases the focus hold without a focusout", () => {
    mount();
    const focusedId = api.show({ title: "Focused", tone: "info", actionLabel: "Act" });
    api.show({ title: "Other", tone: "info" });
    (screen.getByText("Act") as HTMLElement).focus();
    vi.advanceTimersByTime(60000);
    expect(screen.queryByText("Other")).toBeTruthy();
    api.dismiss(focusedId);
    vi.advanceTimersByTime(4000);
    expect(screen.queryByText("Other")).toBeNull();
  });

  test("a toast shown while hovering waits until the pointer leaves", () => {
    const { container } = mount();
    const stack = container.querySelector("div.fixed") as HTMLElement;

    fireEvent.mouseEnter(stack);
    api.show({ title: "Late", tone: "info" });
    vi.advanceTimersByTime(60000);
    expect(screen.queryByText("Late")).toBeTruthy();

    fireEvent.mouseLeave(stack);
    vi.advanceTimersByTime(4000);
    expect(screen.queryByText("Late")).toBeNull();
  });

  test("dismiss(id) removes only that toast", () => {
    mount();
    const first = api.show({ title: "One", tone: "info" });
    api.show({ title: "Two", tone: "info" });
    api.dismiss(first);
    expect(screen.queryByText("One")).toBeNull();
    expect(screen.queryByText("Two")).toBeTruthy();
  });

  test("the close button dismisses the toast", () => {
    mount();
    api.show({ title: "Closable", tone: "info", dismissLabel: "Close it" });
    fireEvent.click(screen.getByLabelText("Close it"));
    expect(screen.queryByText("Closable")).toBeNull();
  });

  test("the action button runs onAction and closes the toast", () => {
    mount();
    const onAction = vi.fn();
    api.show({ title: "Restart", tone: "info", actionLabel: "Restart now", onAction });
    fireEvent.click(screen.getByText("Restart now"));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Restart")).toBeNull();
  });

  test("an empty stack does not capture pointer events", () => {
    const { container } = mount();
    const live = container.querySelector("[aria-live]") as HTMLElement;
    expect(live.className).toContain("pointer-events-none");
    expect(live.className).not.toContain("pointer-events-auto");
    expect(live.className).not.toContain("h-20");

    api.show({ title: "Now", tone: "info" });
    expect(live.className).toContain("pointer-events-auto");
  });

  test("collapsed stack shows 4 toasts; hover expands to at most 5 even with more queued", () => {
    const { container } = mount();
    for (let i = 1; i <= 8; i++) api.show({ title: `T${i}`, tone: "info" });
    expect(screen.queryAllByText(/^T\d$/).length).toBe(4);

    fireEvent.mouseEnter(container.querySelector("div.fixed") as HTMLElement);
    expect(screen.queryAllByText(/^T\d$/).length).toBe(5);
    expect(screen.getByText("T8")).toBeTruthy();
    expect(screen.queryByText("T3")).toBeNull();
  });
});

describe("progress toasts", () => {
  test("a persistent toast never auto-dismisses", () => {
    mount();
    api.show({ title: "Downloading", tone: "info", persistent: true, progressPct: 10 });
    vi.advanceTimersByTime(60000);
    expect(screen.queryByText("Downloading")).toBeTruthy();
  });

  test("update changes the title and progress ring", () => {
    const { container } = mount();
    const id = api.show({ title: "Downloading 10%", tone: "info", persistent: true, progressPct: 10 });
    expect(container.textContent).toContain("10%");

    api.update(id, { title: "Downloading 60%", progressPct: 60 });
    expect(screen.queryByText("Downloading 10%")).toBeNull();
    expect(screen.getByText("Downloading 60%")).toBeTruthy();
    expect(container.textContent).toContain("60%");
  });

  test("update patches the toast in place so the ring can animate", () => {
    const { container } = mount();
    const id = api.show({ title: "Downloading", tone: "info", persistent: true, progressPct: 10 });
    const ring = container.querySelector("svg circle:nth-child(2)");
    expect(ring).toBeTruthy();

    api.update(id, { progressPct: 70 });
    expect(container.querySelector("svg circle:nth-child(2)")).toBe(ring);
  });

  test("update with persistent: false starts the auto-dismiss timer", () => {
    mount();
    const id = api.show({ title: "Working", tone: "info", persistent: true, progressPct: 50 });
    api.update(id, { title: "Done", tone: "success", persistent: false, progressPct: 100 });

    vi.advanceTimersByTime(3999);
    expect(screen.queryByText("Done")).toBeTruthy();
    vi.advanceTimersByTime(1);
    expect(screen.queryByText("Done")).toBeNull();
  });

  test("update on a dismissed or muted id is a no-op", () => {
    mount();
    const id = api.show({ title: "Gone", tone: "info", persistent: true });
    api.dismiss(id);
    api.update(id, { title: "Zombie", persistent: false });
    api.update(-1, { title: "Muted" });
    vi.advanceTimersByTime(10000);
    expect(screen.queryByText("Zombie")).toBeNull();
    expect(screen.queryByText("Muted")).toBeNull();
  });
});

describe("useToast", () => {
  test("throws outside a provider", () => {
    expect(() => render(() => <Capture />)).toThrow("ToastProvider is missing");
  });
});
