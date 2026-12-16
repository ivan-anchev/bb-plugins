// The chat's provider, one per backing provider (model/chat/desks.ts): server-placed, it runs no model.
// Its bridge is bb's way into the relay (relay.ts): what the user sends, Stop, a restart, and the
// models its picker lists. It keeps nothing of its own: which thread is whose chat is the store's,
// and a chat's open turn is the relay's. Experimental: it rests on bb's server bridge.
import type { BbPluginApi, experimental_PluginServerBridge as Bridge, experimental_PluginServerBridgeModel as DeskModel } from "@get-bb/plugin-sdk";
import { CHAT_PROVIDERS, deskIdOf, type ChatProvider } from "../../model/chat/desks.ts";
import type { Relay } from "./relay.ts";

type SdkCatalogModel = Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["models"]>>["models"][number];
/** A model of bb's catalog, down to what the chat's picker shows of it. */
type CatalogModel = Pick<SdkCatalogModel, "model" | "displayName" | "description" | "isDefault" | "defaultReasoningEffort"> & {
  supportedReasoningEfforts: readonly Pick<SdkCatalogModel["supportedReasoningEfforts"][number], "reasoningEffort" | "description">[];
};

type DeskBb = {
  providers: Pick<BbPluginApi["providers"], "register">;
  sdk: { providers: { models(args: { providerId: string }): Promise<{ models: CatalogModel[] }> } };
};

export function registerDesks(bb: DeskBb, relay: Relay): void {
  for (const backing of CHAT_PROVIDERS) {
    const deskId = deskIdOf(backing);
    bb.providers.register({
      id: deskId,
      displayName: `${backing.name} · manager chat`,
      icon: "MessageSquare",
      maintenance: { health: false, usage: false, installation: false },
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
      turnStart: async ({ threadId, input, clientRequestId }) => relay.message(deskId, threadId, input, clientRequestId),
      turnSteer: async ({ threadId, input, clientRequestId }) => relay.message(deskId, threadId, input, clientRequestId),
      threadStop: async ({ threadId }) => {
        await relay.stop(threadId);
        return {};
      },
      // why none in flight: a chat's open turn lives in memory, so bb ends it as interrupted; the work turn goes on in its own thread.
      recoverThreads: async ({ threads }) => {
        await relay.recovered(threads.map(({ threadId }) => threadId));
        return { inFlight: [] };
      },
      // why the backing provider's: the chat's picker offers the models its work thread runs on (forwarding a pick is front-desk 05).
      listModels: async () => ({ models: (await bb.sdk.providers.models({ providerId: backing.id })).models.map(deskModelOf) }),
    };
  }
}

/** A model of the backing provider's catalog as the chat's picker lists it, under the id the work thread takes. */
const deskModelOf = ({ model, displayName, description, isDefault, defaultReasoningEffort, supportedReasoningEfforts }: CatalogModel): DeskModel => ({
  id: model,
  displayName,
  description,
  isDefault,
  defaultReasoningEffort,
  supportedReasoningEfforts: supportedReasoningEfforts.map(({ reasoningEffort, description: level }) => ({ reasoningEffort, description: level })),
});
