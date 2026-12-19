// A question a chat manager's provider asks in its work thread, answered at once: nothing in that
// thread reaches the user's chat, so the question would hold the manager's turn (Claude Code's) or wait unread (Codex's
// form) with nobody to answer it. The answer tells the manager to ask with crew_ask_user instead, and
// its turn goes on. Anything else it asks, an approval included, stays for whoever opens the work
// thread (hidden/asks.ts answerQuestions).
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { answerQuestions, type AsksBb } from "../hidden/asks.ts";
import type { Store } from "../store/store.ts";

/** What a chat manager's own question is answered with. */
const ASK_THE_PLUGIN_WAY =
  "Nothing in this thread reaches the user's chat, so nobody answers a question here. Carry on with your turn, and ask them with crew_ask_user, leaving out issue: it shows in their chat as a question card, returns at once, and their answer wakes you.";

type WorkAsksBb = AsksBb & {
  log: Pick<PluginLogger, "warn">;
  events: { on(event: "interaction.pending", handler: (payload: { thread: { id: string } }) => void | Promise<void>): void };
};

export function answerWorkThreadQuestions(bb: WorkAsksBb, store: Pick<Store, "roleOfThread" | "speaksInChat">): void {
  bb.events.on("interaction.pending", async ({ thread }) => {
    const role = store.roleOfThread(thread.id);
    // why a manager's own thread is its work thread: its ticket binds the thread it runs in.
    if (role?.kind !== "coordinator" || !store.speaksInChat(role.coordinatorId)) return;
    for (const { asked, refused } of await answerQuestions(bb, thread.id, ASK_THE_PLUGIN_WAY)) {
      if (refused !== null) bb.log.warn(`Could not answer "${asked}" in the work thread ${thread.id}; it waits there unseen: ${refused}`);
    }
  });
}
