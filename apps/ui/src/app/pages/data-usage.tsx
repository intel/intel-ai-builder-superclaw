import { createSignal, Show } from "solid-js";
import type { WorkspaceSessionGroup, Client } from "../types";
import TokenUsageView from "./token-usage";
import { t } from "../../i18n";

import type { LlmRouterClient } from "../lib/llmrouter-client";

type DataSubTab = "tokens";

export type DataUsageViewProps = {
  workspaceSessionGroups: WorkspaceSessionGroup[];
  opencodeClient?: Client | null;
  llmRouterClient?: LlmRouterClient | null;
};

export default function DataUsageView(props: DataUsageViewProps) {
  const [subTab, setSubTab] = createSignal<DataSubTab>("tokens");

  return (
    <div class="h-full flex flex-col">
      <div class="flex items-center gap-6 border-b border-dls-border pb-4 mb-4">
        <button
          class={`pb-3 -mb-[17px] text-body-lg font-medium border-b-2 transition-colors ${
            subTab() === "tokens"
              ? "border-dls-accent text-dls-text"
              : "border-transparent text-dls-secondary hover:text-dls-text"
          }`}
          onClick={() => setSubTab("tokens")}
        >
          {t("token.usage_title")}
        </button>
      </div>
      <div class="flex-1">
        <Show when={subTab() === "tokens"}>
          <TokenUsageView
            workspaceSessionGroups={props.workspaceSessionGroups}
            client={props.opencodeClient}
            llmRouterClient={props.llmRouterClient}
          />
        </Show>
      </div>
    </div>
  );
}
