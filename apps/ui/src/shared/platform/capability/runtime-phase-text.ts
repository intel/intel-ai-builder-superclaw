/** How every setup surface words the sandbox start phase. Display only, never a readiness signal. */

import type { RuntimeStartupPhase } from "@different-ai/openwork-contracts/capability";
import { t } from "~/i18n";

export function runtimePhaseText(phase: RuntimeStartupPhase): string {
  return t(`capability.runtime_phase.${phase}`);
}
