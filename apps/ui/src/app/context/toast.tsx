import {
  createContext,
  createSignal,
  For,
  onCleanup,
  useContext,
  type ParentProps,
} from "solid-js";
import { createStore } from "solid-js/store";
import { currentLocale, t } from "../../i18n";
import StatusToast from "../components/status-toast";

export type ToastMessage = {
  id: number;
  title: string;
  description?: string;
  tone: "success" | "info" | "error" | "warning";
  actionLabel?: string;
  onAction?: () => void;
  dismissLabel?: string;
  durationMs?: number;
  // 0-100 shows a progress ring in place of the tone icon.
  progressPct?: number;
  // Stays until dismissed or until update() sets persistent: false.
  persistent?: boolean;
};

export type ToastInput = Omit<ToastMessage, "id"> & { durationMs?: number };
export type ToastApi = {
  show: (input: ToastInput) => number;
  update: (id: number, patch: Partial<ToastInput>) => boolean;
  dismiss: (id: number) => void;
};

const DEFAULT_DURATION_MS = 4000;
const MAX_COLLAPSED_TOASTS = 4;
const MAX_EXPANDED_TOASTS = 5;
const ToastContext = createContext<ToastApi>();

export function ToastProvider(props: ParentProps) {
  // A store keeps each toast's identity across update(), so the card is patched
  // in place and CSS transitions (the progress ring) can run.
  const [items, setItems] = createStore<ToastMessage[]>([]);
  const [expanded, setExpanded] = createSignal(false);
  const timers = new Map<
    number,
    { handle?: ReturnType<typeof setTimeout>; remainingMs: number; startedAt?: number }
  >();

  let nextId = 0;
  let isHovered = false;
  let isFocused = false;
  let stackEl: HTMLDivElement | undefined;
  const isHeld = () => isHovered || isFocused;

  const dismiss = (id: number) => {
    const timer = timers.get(id);
    if (timer?.handle) {
      clearTimeout(timer.handle);
    }
    timers.delete(id);
    setItems((current) => {
      const newItem = current.filter((item) => {
        return item.id !== id;
      });
      return newItem;
    });
    syncTimers();
  };

  const stopTimer = (timer: { handle?: ReturnType<typeof setTimeout>; remainingMs: number; startedAt?: number }) => {
    if (timer.handle) clearTimeout(timer.handle);
    if (timer.startedAt !== undefined) timer.remainingMs -= Date.now() - timer.startedAt;
    timer.handle = undefined;
    timer.startedAt = undefined;
  };

  // Only toasts in the collapsed slice count down; a queued one keeps its
  // remaining time until it is shown.
  const syncTimers = () => {
    // Removing a focused button fires no focusout in Chromium, so drop a stale hold.
    if (isFocused && !stackEl?.contains(document.activeElement)) {
      isFocused = false;
      setExpanded(isHovered);
    }
    if (isHeld()) return;
    const visible = new Set(items.slice(0, MAX_COLLAPSED_TOASTS).map((item) => item.id));
    for (const [id, timer] of timers) {
      if (!visible.has(id)) {
        stopTimer(timer);
      } else if (!timer.handle) {
        timer.startedAt = Date.now();
        timer.handle = setTimeout(() => dismiss(id), timer.remainingMs);
      }
    }
  };

  const pauseTimer = () => {
    for (const timer of timers.values()) stopTimer(timer);
  };

  const resumeTimer = () => {
    if (!isHeld()) syncTimers();
  };

  const show = (input: ToastInput) => {
    const { durationMs, ...message } = input;
    const id = ++nextId;
    if (message.persistent) {
      setItems((current) => [{ ...message, id }, ...current]);
      syncTimers();
      return id;
    }
    const duration =
      durationMs && durationMs > 0 ? durationMs : DEFAULT_DURATION_MS;
    timers.set(id, { remainingMs: duration });
    setItems((current) => [
      { ...message, id, durationMs: duration },
      ...current,
    ]);
    syncTimers();
    return id;
  };

  const update = (id: number, patch: Partial<ToastInput>): boolean => {
    if (id < 0 || !items.some((item) => item.id === id)) return false;
    const { durationMs, ...rest } = patch;
    const becomesTimed = rest.persistent === false;
    const becomesPersistent = rest.persistent === true;
    const duration =
      durationMs && durationMs > 0 ? durationMs : DEFAULT_DURATION_MS;
    setItems(
      (item) => item.id === id,
      {
        ...rest,
        ...(becomesTimed ? { durationMs: duration } : {}),
        ...(becomesPersistent ? { durationMs: undefined } : {}),
      },
    );
    const timer = timers.get(id);
    if (becomesPersistent && timer) {
      stopTimer(timer);
      timers.delete(id);
    }
    if (becomesTimed && !timer) timers.set(id, { remainingMs: duration });
    syncTimers();
    return true;
  };

  onCleanup(() => {
    for (const timer of timers.values()) {
      if (timer.handle) clearTimeout(timer.handle);
    }
    timers.clear();
  });

  return (
    <ToastContext.Provider value={{ show, update, dismiss }}>
      {props.children}
      <div
        ref={stackEl}
        class={`cursor-pointer pointer-events-none fixed right-6 z-100 w-[min(24rem,calc(100vw-3rem))] max-sm:left-3 max-sm:right-3         max-sm:w-auto bottom-12`}
        onMouseEnter={() => {
          isHovered = true;
          setExpanded(true);
          pauseTimer();
        }}
        onMouseLeave={() => {
          isHovered = false;
          setExpanded(isHeld());
          resumeTimer();
        }}
        onFocusIn={() => {
          isFocused = true;
          setExpanded(true);
          pauseTimer();
        }}
        onFocusOut={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          isFocused = false;
          setExpanded(isHeld());
          resumeTimer();
        }}
      >
        <div
          aria-live="polite"
          class={`relative ${
            items.length === 0
              ? "pointer-events-none"
              : expanded()
                ? "pointer-events-auto max-h-[calc(100vh-5rem)] space-y-2 overflow-y-auto"
                : "pointer-events-auto h-20"
          }`}
        >
          <For
            each={items.slice(
              0,
              expanded() ? MAX_EXPANDED_TOASTS : MAX_COLLAPSED_TOASTS,
            )}
          >
            {(item, index) => (
              <div
                class={`transition-all duration-300 ${
                  expanded()
                    ? "relative"
                    : "absolute inset-x-0 bottom-0"
                }`}
                style={{
                  "z-index": 40 - index(),
                  transform: expanded()
                    ? "none"
                    : `translateY(${-index() * 8}px) scale(${1 - index() * 0.04})`,
                  opacity: expanded() || index() === 0 ? 1 : 0.7,
                }}
              >
                <StatusToast
                  open
                  title={item.title}
                  description={item.description}
                  tone={item.tone}
                  actionLabel={item.actionLabel}
                  onAction={() => {
                    item.onAction?.();
                    dismiss(item.id);
                  }}
                  durationMs={item.durationMs}
                  elapsedMs={
                    (item.durationMs ?? 0) -
                    (timers.get(item.id)?.remainingMs ?? item.durationMs ?? 0)
                  }
                  paused={expanded()}
                  compact={items.length > 1 && !expanded()}
                  progressPct={item.progressPct}
                  dismissLabel={item.dismissLabel ?? t("common.dismiss", currentLocale())}
                  onDismiss={() => dismiss(item.id)}
                />
              </div>
            )}
          </For>
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("ToastProvider is missing");
  }
  return context;
}
