import type { PluginLogger } from "@get-bb/plugin-sdk";
import { answerQuestions, type AsksBb } from "../hidden/asks.ts";
import type { Store } from "../store/store.ts";

const ASK_THE_PLUGIN_WAY =
  "Nothing in this thread reaches the user's chat, so nobody answers a question here. Carry on with your turn, and ask them with crew_ask_user, leaving out issue: it shows in their chat as a question card, returns at once, and their answer wakes you.";

type WorkAsksBb = AsksBb & {
  log: Pick<PluginLogger, "warn">;
  events: { on(event: "interaction.pending", handler: (payload: { thread: { id: string } }) => void | Promise<void>): void };
};

export function answerWorkThreadQuestions(bb: WorkAsksBb, store: Pick<Store, "roleOfThread" | "speaksInChat">): void {
  bb.events.on("interaction.pending", async ({ thread }) => {
    const role = store.roleOfThread(thread.id);
    if (role?.kind !== "coordinator" || !store.speaksInChat(role.coordinatorId)) return;
    for (const { asked, refused } of await answerQuestions(bb, thread.id, ASK_THE_PLUGIN_WAY)) {
      if (refused !== null) bb.log.warn(`Could not answer "${asked}" in the work thread ${thread.id}; it waits there unseen: ${refused}`);
    }
  });
}
