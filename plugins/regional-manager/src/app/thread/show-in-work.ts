// Show in work thread, among bb's actions on each of the manager's messages in its chat: it opens the
// hidden work thread in a split on the right at the work turn that wrote the message, so the user sees
// how one answer was made without reading the whole log. A message of several rows opens its first
// row's turn; each row has its own action (chat/news-rows.tsx). The plugin's own lines, and a message
// whose turn the plugin can't tell, open the work thread unanchored. Not on the user's messages, nor
// in any thread that isn't a manager's chat with a work thread.
import { useRpc, type PluginMessageActionRegistration, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract } from "../../contract.ts";
import { openWork, useWorkThreadOf } from "./work-thread.ts";

/** What each message's action is derived from: the chat's work thread (null: the thread is no chat with one), and the plugin's RPC, which finds a message's turn. */
type Data = { workThreadId: string | null; rpc: PluginRpcClient<typeof contract> };

export const SHOW_IN_WORK = "Show in work thread";

export const showInWorkAction: PluginMessageActionRegistration<Data> = {
  id: "show-in-work-thread",
  title: SHOW_IN_WORK,
  icon: "PanelRight",
  // why hooks here: bb calls this once per timeline on screen, as a hook.
  experimental_useData: ({ threadId }) => ({ workThreadId: useWorkThreadOf(threadId), rpc: useRpc<typeof contract>() }),
  experimental_item: ({ message, data: { workThreadId, rpc }, navigate }) =>
    workThreadId === null || message.role !== "assistant"
      ? null
      : {
          label: SHOW_IN_WORK,
          run: async () => {
            const unanchored = { workThreadId, messageSeq: null };
            // why unanchored when the plugin answers none, or its read fails: the work thread still holds the turn, and the press still opens it.
            const target = await rpc.call("workTurnOfMessage", { threadId: message.threadId, messageSeq: message.experimental_messageSeq }).catch(() => null);
            openWork(navigate, target ?? unanchored);
          },
        },
};
