// What a chat manager's provider asks a person in its work thread, declined at once: the user never
// sees that thread, so a question there would hold the manager's turn with nobody to answer it. The
// decline tells the manager to ask with crew_ask_user instead, and its turn goes on (hidden/asks.ts).
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { declineAsks, type AsksBb } from "../hidden/asks.ts";
import type { Store } from "../store/store.ts";

type WorkAsksBb = AsksBb & {
  log: Pick<PluginLogger, "warn">;
  events: { on(event: "interaction.pending", handler: (payload: { thread: { id: string } }) => void | Promise<void>): void };
};

export function declineWorkThreadAsks(bb: WorkAsksBb, store: Pick<Store, "roleOfThread" | "chat">): void {
  bb.events.on("interaction.pending", async ({ thread }) => {
    const role = store.roleOfThread(thread.id);
    if (role?.kind !== "coordinator" || store.chat(role.coordinatorId)?.workThreadId !== thread.id) return;
    for (const { asked, refused } of await declineAsks(bb, thread.id, "manager")) {
      if (refused !== null) bb.log.warn(`Could not decline "${asked}" in the work thread ${thread.id}; it waits there unseen: ${refused}`);
    }
  });
}
