import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args?: unknown) => undefined),
  closeRequested: null as null | (() => void),
  windowClose: vi.fn(async () => undefined),
}));

vi.mock("~/shared/platform/runtime-env", () => ({ isTauriRuntime: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    close: tauri.windowClose,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event: string, handler: () => void) => {
    tauri.closeRequested = handler;
    return () => {
      tauri.closeRequested = null;
    };
  }),
}));

import SetupCloseConfirmDialog from "./setup-close-confirm-dialog";
import BackendBootOverlay from "./backend-boot-overlay";
import RestartRequiredDialog from "~/shared/ui/restart-required-dialog";
import { formatElapsed } from "~/shared/ui/setup-elapsed-note";
import { holdSetupCloseGuard, setupCloseGuardActive } from "~/shared/platform/setup-close-guard";
import { createStartupActivationCloseGuard } from "../capability/capability-startup-resolver.steps";

const guardCalls = () =>
  tauri.invoke.mock.calls.filter(([cmd]) => cmd === "set_setup_close_guard").map(([, args]) => args);

beforeEach(() => {
  tauri.invoke.mockClear();
  tauri.windowClose.mockClear();
});
afterEach(() => {
  cleanup();
  holdSetupCloseGuard("a", false);
  holdSetupCloseGuard("b", false);
  vi.useRealTimers();
});

describe("setup close guard (#4064)", () => {
  test("tells the desktop shell once when setup starts and once when the last holder stops", () => {
    holdSetupCloseGuard("a", true);
    holdSetupCloseGuard("b", true);
    holdSetupCloseGuard("a", false);
    expect(guardCalls()).toEqual([{ active: true }]);
    holdSetupCloseGuard("b", false);
    expect(guardCalls()).toEqual([{ active: true }, { active: false }]);
  });

  test("a startup activation holds it from its first poll until it ends, and releases it on unmount (#4100)", () => {
    const pending: boolean[] = [];
    createRoot((dispose) => {
      const guard = createStartupActivationCloseGuard((value) => pending.push(value));
      expect(setupCloseGuardActive()).toBe(false);
      guard.started();
      expect(setupCloseGuardActive()).toBe(true);
      guard.ended();
      expect(setupCloseGuardActive()).toBe(false);
      guard.started();
      guard.succeeded();
      expect(setupCloseGuardActive()).toBe(false);
      guard.started();
      dispose();
    });
    expect(setupCloseGuardActive()).toBe(false);
    // A failed activation keeps its pending flag: the startup overlay still owns the screen.
    expect(pending).toEqual([true, true, false, true]);
  });
});

describe("SetupCloseConfirmDialog (#4064)", () => {
  const requestClose = async () => {
    await vi.waitFor(() => expect(tauri.closeRequested).not.toBeNull());
    tauri.closeRequested?.();
  };

  test("asks when the shell holds a close during setup, and Keep re-arms the guard", async () => {
    holdSetupCloseGuard("a", true);
    render(() => <SetupCloseConfirmDialog onCloseAnyway={vi.fn()} />);
    expect(screen.queryByText("Setup is still running")).toBeNull();
    await requestClose();
    expect(await screen.findByText("Setup is still running")).toBeTruthy();
    tauri.invoke.mockClear();
    fireEvent.click(screen.getByText("Keep setup running"));
    expect(screen.queryByText("Setup is still running")).toBeNull();
    expect(guardCalls()).toEqual([{ active: true }]);
  });

  test("Close anyway closes the app", async () => {
    holdSetupCloseGuard("a", true);
    const closeAnyway = vi.fn();
    render(() => <SetupCloseConfirmDialog onCloseAnyway={closeAnyway} />);
    await requestClose();
    fireEvent.click(await screen.findByText("Close anyway"));
    expect(closeAnyway).toHaveBeenCalledOnce();
  });

  test("goes away when setup finishes while it is open", async () => {
    holdSetupCloseGuard("a", true);
    render(() => <SetupCloseConfirmDialog onCloseAnyway={vi.fn()} />);
    await requestClose();
    await screen.findByText("Setup is still running");
    holdSetupCloseGuard("a", false);
    expect(screen.queryByText("Setup is still running")).toBeNull();
  });

  test("a close that arrives after setup ended closes the window instead of asking (#4100)", async () => {
    render(() => <SetupCloseConfirmDialog onCloseAnyway={vi.fn()} />);
    await requestClose();
    expect(screen.queryByText("Setup is still running")).toBeNull();
    expect(tauri.windowClose).toHaveBeenCalledOnce();
  });

  test("Tab stays inside the dialog, and focus returns to where it was (#4100)", async () => {
    const before = document.createElement("button");
    document.body.appendChild(before);
    before.focus();
    holdSetupCloseGuard("a", true);
    render(() => <SetupCloseConfirmDialog onCloseAnyway={vi.fn()} />);
    await requestClose();
    const keep = await screen.findByText("Keep setup running");
    const anyway = screen.getByText("Close anyway");
    await vi.waitFor(() => expect(document.activeElement).toBe(keep.closest("button")));
    fireEvent.keyDown(keep, { key: "Tab" });
    expect(document.activeElement).toBe(anyway.closest("button"));
    fireEvent.keyDown(anyway, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(keep.closest("button"));
    fireEvent.click(keep);
    expect(document.activeElement).toBe(before);
    before.remove();
  });
});

describe("setup elapsed note (#4064)", () => {
  test("formats minutes and seconds", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65.9)).toBe("1:05");
    expect(formatElapsed(600)).toBe("10:00");
  });

  test("the Apply model change dialog counts up only while applying", async () => {
    vi.useFakeTimers();
    const dialog = (applying: boolean) => (
      <RestartRequiredDialog open={true} applying={applying} onNotNow={vi.fn()} onApply={vi.fn()} />
    );
    const { unmount } = render(() => dialog(false));
    expect(screen.queryByTestId("setup-elapsed-note")).toBeNull();
    unmount();
    render(() => dialog(true));
    expect(screen.getByTestId("setup-elapsed-note").textContent).toContain("Elapsed 0:00.");
    await vi.advanceTimersByTimeAsync(65_000);
    expect(screen.getByTestId("setup-elapsed-note").textContent).toContain("Elapsed 1:05.");
    expect(screen.getByTestId("setup-elapsed-note").textContent).toContain("Keep SuperClaw open.");
  });

  test("the startup overlay shows it while starting and hides it on an error", () => {
    const overlay = (error: string | null) => (
      <BackendBootOverlay stage="init" message={null} pct={10} error={error} ready={false} showSetupElapsed={true} />
    );
    const { unmount } = render(() => overlay(null));
    expect(screen.getByTestId("setup-elapsed-note")).toBeTruthy();
    unmount();
    render(() => overlay("boom"));
    expect(screen.queryByTestId("setup-elapsed-note")).toBeNull();
  });
});
