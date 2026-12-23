import { beforeEach, describe, expect, test, vi } from "vitest";

const { invoke, openUrlPlugin, tauri } = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string): Promise<unknown> => undefined),
  openUrlPlugin: vi.fn(async (_url: string) => undefined),
  tauri: { value: true },
}));
vi.mock("../utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils")>()),
  isTauriRuntime: () => tauri.value,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: openUrlPlugin }));

import { LICENSE_AGREEMENT_URL, openLicenseAgreement } from "./settings.platform-actions";

describe("openLicenseAgreement", () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    openUrlPlugin.mockReset().mockResolvedValue(undefined);
    tauri.value = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  test("opens the installed copy and nothing else when it is installed", async () => {
    await openLicenseAgreement();
    expect(invoke).toHaveBeenCalledWith("open_license_agreement");
    expect(openUrlPlugin).not.toHaveBeenCalled();
  });

  test("opens the web copy in a Debug or source build, which has no oss_info", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "open_license_agreement") throw "license_agreement_not_installed";
      return undefined;
    });
    await openLicenseAgreement();
    expect(openUrlPlugin).toHaveBeenCalledWith(LICENSE_AGREEMENT_URL);
  });

  test("opens the web copy when the installed copy fails to open", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "open_license_agreement") throw "Failed to open C:\\SuperClaw\\oss_info\\license.rtf";
      return undefined;
    });
    await openLicenseAgreement();
    expect(openUrlPlugin).toHaveBeenCalledWith(LICENSE_AGREEMENT_URL);
  });

  test("opens the web copy in the browser UI", async () => {
    tauri.value = false;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await openLicenseAgreement();
    expect(invoke).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(LICENSE_AGREEMENT_URL, "_blank", "noopener,noreferrer");
  });
});
