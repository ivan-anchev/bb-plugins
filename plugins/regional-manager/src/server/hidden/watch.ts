import type { CheckerRole } from "../../model/role.ts";
import { declineAsks, type AsksBb } from "./asks.ts";

const STALL_MS = 30 * 60_000;

export type ActivityBb = {
  sdk: { threads: { events: { list(args: { threadId: string; order: "desc"; limit: string }): Promise<{ createdAt: number }[]> } } };
};

async function stalled(bb: ActivityBb, threadId: string, since: number, now: number): Promise<boolean> {
  const [latest] = await bb.sdk.threads.events.list({ threadId, order: "desc", limit: "1" });
  return now - (latest?.createdAt ?? since) >= STALL_MS;
}

type Watched = { kind: "running"; declined: string[] } | { kind: "ended"; reason: string };

export async function watchHidden(
  bb: AsksBb & ActivityBb,
  thread: { id: string; hasPendingInteraction: boolean; createdAt: number },
  who: CheckerRole["kind"],
  declinedBefore: readonly string[],
  now: number,
): Promise<Watched> {
  if (thread.hasPendingInteraction) {
    const declined = await declineAsks(bb, thread.id, who);
    const refused = declined.find(({ refused }) => refused !== null);
    if (refused !== undefined) return { kind: "ended", reason: `its ${who} asked a person "${refused.asked}", and bb refused the plugin's decline: ${refused.refused}` };
    return { kind: "running", declined: declined.map(({ asked }) => asked) };
  }
  if (!(await stalled(bb, thread.id, thread.createdAt, now))) return { kind: "running", declined: [] };
  const asked = declinedBefore.length === 0 ? "" : `, after the plugin declined what it asked a person (${declinedBefore.map((ask) => `"${ask}"`).join("; ")})`;
  return { kind: "ended", reason: `its ${who} showed no activity for ${STALL_MS / 60_000} minutes${asked}` };
}
