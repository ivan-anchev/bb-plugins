// crew_reply: the only way a manager with a chat speaks to the user. Offered to every manager, so a
// chat turned on mid-session needs no new session; a manager with no chat is refused it, since its
// own thread is where the user reads it. Parsing the call is here; posting it is the relay's.
import { z } from "zod";
import type { Store } from "../store/store.ts";
import { failed, forManager, type ToolsBb } from "../tools/tool-kit.ts";
import type { Relay } from "./relay.ts";

export const REPLY = "crew_reply";

/** A chat message's limit: room for a whole answer, not a report (reports live in memory files). */
const MAX_REPLY_CHARS = 8_000;

type Deps = { store: Pick<Store, "roleOfThread">; relay: Pick<Relay, "reply"> };

export function registerReplyTool(bb: ToolsBb, { store, relay }: Deps): void {
  bb.agents.registerTool({
    name: REPLY,
    description:
      "Send the user a message in their chat: the only way your words reach them, since they never see this thread. Markdown; name issues by their links. One call per turn, with the whole message, once you have it: a second is refused. After it, write nothing: nobody reads text here. To say nothing, end the turn with crew_end_turn.",
    presentation: { label: { pending: "Replying to the user", completed: "Replied to the user" }, icon: { glyph: "MessageCircle" } },
    parameters: z.object({ text: z.string().trim().min(1).max(MAX_REPLY_CHARS).describe("The message, in Markdown, written as your rules say you write to the user.") }),
    execute: forManager(store, REPLY, async (id, { text }) => {
      const said = await relay.reply(id, text);
      switch (said) {
        case "posted":
          return "Posted in the user's chat. Your turn's message is sent: write nothing more, and finish only your bookkeeping.";
        case "already-said":
          return failed(`${REPLY} is refused: you already replied this turn, and the user gets one message per turn. Say the rest in your next turn if it still matters.`);
        case "no-chat":
          return failed(`${REPLY} is refused: you have no chat, so the user reads you in this thread. Write your reply here, as your turn's final text.`);
        case "not-open":
          return failed(`${REPLY} is refused: your chat is still opening, and couldn't show the message yet. Call ${REPLY} again in a moment with the same text.`);
        default:
          return said satisfies never;
      }
    }),
  });
}
