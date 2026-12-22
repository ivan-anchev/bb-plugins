import { useRpc, type PluginMessageActionRegistration, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract } from "../../contract.ts";
import { openWork, useWorkThreadOf } from "./work-thread.ts";

type Data = { workThreadId: string | null; rpc: PluginRpcClient<typeof contract> };

export const SHOW_IN_WORK = "Show in work thread";

export const showInWorkAction: PluginMessageActionRegistration<Data> = {
  id: "show-in-work-thread",
  title: SHOW_IN_WORK,
  icon: "PanelRight",
  experimental_useData: ({ threadId }) => ({ workThreadId: useWorkThreadOf(threadId), rpc: useRpc<typeof contract>() }),
  experimental_item: ({ message, data: { workThreadId, rpc }, navigate }) =>
    workThreadId === null || message.role !== "assistant"
      ? null
      : {
          label: SHOW_IN_WORK,
          run: async () => {
            const unanchored = { workThreadId, messageSeq: null };
            const target = await rpc.call("workTurnOfMessage", { threadId: message.threadId, messageSeq: message.experimental_messageSeq }).catch(() => null);
            openWork(navigate, target ?? unanchored);
          },
        },
};
