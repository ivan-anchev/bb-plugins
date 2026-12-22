import type { BbPluginApi, experimental_PluginServerBridge as Bridge, experimental_PluginServerBridgeModel as DeskModel } from "@get-bb/plugin-sdk";
import { pickedReasoningLevel, type CatalogModel } from "../../model/agent/execution.ts";
import { CHAT_PROVIDERS, deskIdOf, isManagerLevel, type ChatProvider } from "../../model/chat/desks.ts";
import { loaded } from "../execution/catalog.ts";
import type { ChatQuestions } from "./questions/chat-questions.ts";
import type { Relay } from "./relay/relay.ts";

type SdkCatalog = Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["models"]>>;
type SdkCatalogModel = SdkCatalog["models"][number];
type PickerModel = Omit<CatalogModel, "supportedReasoningEfforts"> &
  Pick<SdkCatalogModel, "displayName" | "description"> & {
    supportedReasoningEfforts: readonly Pick<SdkCatalogModel["supportedReasoningEfforts"][number], "reasoningEffort" | "description">[];
  };

type DeskBb = {
  providers: Pick<BbPluginApi["providers"], "register">;
  sdk: { providers: { models(args: { providerId: string }): Promise<Pick<SdkCatalog, "modelLoadError"> & { models: PickerModel[]; selectedOnlyModels: PickerModel[] }> } };
};

export function registerDesks(bb: DeskBb, relay: Relay, questions: Pick<ChatQuestions, "presentOpen">): void {
  for (const backing of CHAT_PROVIDERS) {
    const deskId = deskIdOf(backing);
    bb.providers.register({
      id: deskId,
      displayName: `${backing.name} · manager chat`,
      maintenance: { health: true, usage: false, installation: false },
      experimental_visibility: "installed",
      capabilities: { supportsServiceTier: false, supportsNativeUserQuestion: true, fork: "none", supportsManualCompaction: false, supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ["auto"], reasoningLevels: backing.reasoningLevels },
      composerActions: [],
      completedTurnDisplay: "flat",
      experimental_placement: "server",
      experimental_serverBridge: (host): Bridge => {
        relay.attach(deskId, host);
        return bridgeOf(deskId, backing);
      },
    });
  }

  function bridgeOf(deskId: string, backing: ChatProvider): Bridge {
    return {
      threadStart: async ({ threadId }) => ({ providerThreadId: threadId }),
      threadResume: async ({ threadId, providerThreadId }) => {
        await relay.resumed(threadId);
        return { providerThreadId };
      },
      turnStart: async ({ threadId, input, clientRequestId, options }) => relay.message(deskId, threadId, input, clientRequestId, options),
      turnSteer: async ({ threadId, input, clientRequestId, options }) => relay.message(deskId, threadId, input, clientRequestId, options),
      threadStop: async ({ threadId }) => {
        await relay.stop(threadId);
        return {};
      },
      recoverThreads: async ({ threads }) => {
        await relay.recovered(threads.map(({ threadId }) => threadId));
        questions.presentOpen(deskId);
        return { inFlight: [] };
      },
      listModels: async () => {
        const { models, selectedOnlyModels } = loaded(backing.id, await bb.sdk.providers.models({ providerId: backing.id }));
        return { models: models.flatMap(deskModelOf), selectedOnlyModels: selectedOnlyModels.flatMap(deskModelOf) };
      },
    };
  }
}

function deskModelOf(catalogModel: PickerModel): DeskModel[] {
  const levels = catalogModel.supportedReasoningEfforts.filter(({ reasoningEffort }) => isManagerLevel(reasoningEffort));
  const [lowest] = levels;
  if (lowest === undefined) return [];
  const picked = pickedReasoningLevel({ ...catalogModel, supportedReasoningEfforts: levels });
  return [
    {
      id: catalogModel.model,
      displayName: catalogModel.displayName,
      description: catalogModel.description,
      isDefault: catalogModel.isDefault,
      defaultReasoningEffort: levels.some(({ reasoningEffort }) => reasoningEffort === picked) ? picked : lowest.reasoningEffort,
      supportedReasoningEfforts: levels.map(({ reasoningEffort, description }) => ({ reasoningEffort, description })),
    },
  ];
}
