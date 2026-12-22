// The chat's provider, one per backing provider (model/chat/desks.ts): server-placed, it runs no model.
// Its bridge is bb's way into the relay (relay/relay.ts): what the user sends, Stop, a restart, and the
// models its picker lists; once it recovers, the questions waiting in its chats come back
// (questions/chat-questions.ts). It keeps nothing of its own: which thread is whose chat is the
// store's, and a chat's open turn is the relay's. Experimental: it rests on bb's server bridge.
import type { BbPluginApi, experimental_PluginServerBridge as Bridge, experimental_PluginServerBridgeModel as DeskModel } from "@get-bb/plugin-sdk";
import { pickedReasoningLevel, type CatalogModel } from "../../model/agent/execution.ts";
import { CHAT_PROVIDERS, deskIdOf, isManagerLevel, type ChatProvider } from "../../model/chat/desks.ts";
import { loaded } from "../execution/catalog.ts";
import type { ChatQuestions } from "./questions/chat-questions.ts";
import type { Relay } from "./relay/relay.ts";

type SdkCatalog = Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["models"]>>;
type SdkCatalogModel = SdkCatalog["models"][number];
/** A model of bb's catalog as the chat's picker shows it: the plugin's catalog model, with its names and each level's. */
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
      // why no icon: the plugin's app draws a desk as its backing provider's logo (app/chat/desk/desk-icons.tsx).
      // why health declared, and listed only where installed: bb lists such a provider only once a probe through its host bridge says it is
      // installed, and a desk has none, so bb's new-thread picker never offers one while its chat's own picker still does (bb 0.52, measured live).
      maintenance: { health: true, usage: false, installation: false },
      experimental_visibility: "installed",
      // why one permission mode and no service tier: the work thread holds both; the chat only relays.
      capabilities: { supportsServiceTier: false, supportsNativeUserQuestion: true, fork: "none", supportsManualCompaction: false, supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ["auto"], reasoningLevels: backing.reasoningLevels },
      composerActions: [],
      // why flat: a chat turn holds only messages, so a "Worked for" fold would hide the reply itself (BBP-242).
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
      // why the chat's own id: a desk keeps no session of its own, so the thread is its own provider thread.
      threadStart: async ({ threadId }) => ({ providerThreadId: threadId }),
      // why restore here: a desk thread's session resumes after a restart or a reload, when the relay holds nothing of it.
      threadResume: async ({ threadId, providerThreadId }) => {
        await relay.resumed(threadId);
        return { providerThreadId };
      },
      // why the relay answers through the host: bb waits on turnStart only for acceptance.
      turnStart: async ({ threadId, input, clientRequestId, options }) => relay.message(deskId, threadId, input, clientRequestId, options),
      turnSteer: async ({ threadId, input, clientRequestId, options }) => relay.message(deskId, threadId, input, clientRequestId, options),
      threadStop: async ({ threadId }) => {
        await relay.stop(threadId);
        return {};
      },
      // why none in flight: a chat's open turn lives in memory, so bb ends it as interrupted; the work turn goes on in its own thread.
      // why the open questions shown again here: bb calls it as the desk registers, after a restart or a reload, and it rejected every card it held.
      recoverThreads: async ({ threads }) => {
        await relay.recovered(threads.map(({ threadId }) => threadId));
        questions.presentOpen(deskId);
        return { inFlight: [] };
      },
      // why the backing provider's: the chat's picker offers the models its work thread runs on, and a pick moves the work thread (relay/forward.ts).
      // why its selected-only models too: a manager can run on one (an alias such as sonnet), and its chat's picker must show it.
      // why refused when bb can't load them: bb shows the picker's load error with its reason, where its fallbacks would offer models the work thread may not run.
      listModels: async () => {
        const { models, selectedOnlyModels } = loaded(backing.id, await bb.sdk.providers.models({ providerId: backing.id }));
        return { models: models.flatMap(deskModelOf), selectedOnlyModels: selectedOnlyModels.flatMap(deskModelOf) };
      },
    };
  }
}

/**
 * A model of the backing provider's catalog as the chat's picker lists it, under the id the work
 * thread takes, with only the levels a manager runs on (Medium or higher); none, for a model that
 * lists none of them. Its default is the plugin's pick among those levels (high, else medium, else
 * the model's own), else the lowest of them. why not the model's own default: a Codex model's is
 * low, and the picker would move a manager to low as the user picks the model.
 */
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
