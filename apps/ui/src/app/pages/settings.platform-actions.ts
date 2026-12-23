/** Thin wrappers over the platform open/reveal actions used by Settings. */
import { isTauriRuntime } from "../utils";

export async function openUrl(url: string) {
  let host = "unknown";
  try {
    host = new URL(url).host || "unknown";
  } catch {
    host = "invalid-url";
  }
  console.info(
    `[ui] external open intent source=settings.openUrl host=${host}`,
  );
  if (isTauriRuntime()) {
    const [{ invoke }, { openUrl }] = await Promise.all([
      import("@tauri-apps/api/core"),
      import("@tauri-apps/plugin-opener"),
    ]);
    // The Gmail guide opens pages without a click in SuperClaw; without this the
    // browser opens them behind SuperClaw.
    try {
      await invoke("allow_browser_foreground");
    } catch {
      // Best effort: the page still opens, just possibly behind SuperClaw.
    }
    await openUrl(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/**
 * Where the License Agreement is read when no installed copy can be opened: the browser UI,
 * a Debug or source build (no `oss_info` beside the executable), or an opener failure.
 */
export const LICENSE_AGREEMENT_URL = "https://github.com/intel/intel-ai-builder-superclaw/blob/main/LICENSE";

/**
 * Opens the License Agreement the installer put in `oss_info` (`license.rtf`, or `LICENSE.txt`
 * when no app is registered for `.rtf`). Falls back to `LICENSE_AGREEMENT_URL`, so the
 * control always opens something.
 */
export async function openLicenseAgreement() {
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      await invoke("open_license_agreement");
      return;
    } catch (error) {
      console.warn("[settings] License Agreement not opened from oss_info, opening the web copy", error);
    }
  }
  await openUrl(LICENSE_AGREEMENT_URL);
}

export async function revealItemInDir(path: string) {
  if (!isTauriRuntime()) return;
  const { openPath, revealItemInDir } =
    await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch(() => openPath(path));
}
