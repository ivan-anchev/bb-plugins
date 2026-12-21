// A thread's turns, as `bb thread log <id> --all --json` records them: who started each, the messages
// it showed, how each of its crew_reply calls ended, and how many questions it asked the user with
// crew_ask_user. Pure: chat-noise.ts reads the log from bb.
//
// A turn is the events from one turn/started to the next; the client/turn/requested events before
// it say who started it. Who that is depends on what the thread is to its manager (Role).
import { z } from "zod";

/** What the thread is to its manager: its one thread (no chat), its chat, or the work thread behind its chat. */
export type Role = "one-thread" | "chat" | "work";

/** Who started a turn: the user, the plugin (a wake, or a chat's own post), or another thread's agent. */
export type By = "user" | "wake" | "agent";

/** Why the plugin refused a crew_reply: a summary too long to show, or anything else. */
type Refusal = "length" | "other";

/**
 * How one crew_reply call ended, and when: posted as an answer, sent as news in a message of its
 * own (0.61 to 0.65 also added news as a row of an unread message, which counts as sent), kept
 * while the user's turn held it, or refused.
 */
export type Reply = { at: number; now: boolean } & ({ outcome: "posted" | "sent" | "kept" } | { outcome: "refused"; why: Refusal });

/** A message a turn showed: when it completed, and its Markdown. */
export type Said = { at: number; text: string };

export type Turn = { seq: number; at: number; by: By; messages: Said[]; replies: Reply[]; asked: number };

/** The turns of a thread's events, oldest first, from the first turn on, as the log stood at `until`: nothing logged later counts. */
export function turnsOf(events: readonly Event[], role: Role, until = Number.POSITIVE_INFINITY): Turn[] {
  const turns: Turn[] = [];
  let requests: Request[] = [];
  for (const event of [...events].filter(({ createdAt }) => createdAt <= until).sort((a, b) => a.seq - b.seq)) {
    const turn = turns.at(-1);
    if (event.type === "client/turn/requested") requests.push(requestSchema.parse(event.data));
    else if (event.type === "turn/started") {
      turns.push({ seq: event.seq, at: event.createdAt, by: whoStarted(requests, role), messages: [], replies: [], asked: 0 });
      requests = [];
    } else if (event.type === "item/completed" && turn !== undefined) addItem(turn, event.createdAt, itemOf(event.data));
  }
  return turns;
}

/** A logged event, as the log's JSON holds it; its data is read by type. */
export const eventSchema = z.object({ seq: z.number(), createdAt: z.number(), type: z.string(), data: z.unknown() });
export type Event = z.infer<typeof eventSchema>;

// ------------------------------------------------------------------ layer 2

const requestSchema = z.object({
  initiator: z.string(),
  originPluginId: z.string().nullish(),
  input: z.array(z.object({ visibility: z.string().optional() })).default([]),
});
type Request = z.infer<typeof requestSchema>;

/**
 * Who started a turn, from the requests before it: the user over a wake over an agent. A turn no
 * request started is the plugin's: in a chat, a post of its own, such as waiting news.
 * - one-thread: the plugin's requests are wakes (as the baseline was first measured: a goal passed
 *   on at a start counts too, and comes before any day measured), an agent's are an agent's, the rest the user's.
 * - chat: every request is the user's message.
 * - work: the plugin's shown requests are the user's messages, which the chat passes on; its
 *   agent-only ones, and any other that isn't an agent's, are wakes: the user speaks only in the chat.
 */
function whoStarted(requests: readonly Request[], role: Role): By {
  const by = new Set(requests.map((request) => byOf(request, role)));
  return by.has("user") ? "user" : by.has("agent") && !by.has("wake") ? "agent" : "wake";
}

function byOf({ initiator, originPluginId, input }: Request, role: Role): By {
  const fromPlugin = originPluginId === PLUGIN_ID;
  switch (role) {
    case "one-thread":
      return fromPlugin ? "wake" : initiator === "agent" ? "agent" : "user";
    case "chat":
      return "user";
    case "work":
      return fromPlugin && input.some(({ visibility }) => visibility !== "agent-only") ? "user" : initiator === "agent" ? "agent" : "wake";
    default:
      return role satisfies never;
  }
}

const PLUGIN_ID = "regional-manager";

const itemSchema = z.object({
  // why only the turn's own items: a nested agent's message, under a tool call, is not the manager's.
  parentToolCallId: z.never().optional(),
  item: z.discriminatedUnion("type", [
    z.object({ type: z.literal("agentMessage"), text: z.string() }),
    z.object({ type: z.literal("toolCall"), tool: z.string(), status: z.string(), arguments: z.unknown(), result: z.string().nullish() }),
  ]),
});
type Item = z.infer<typeof itemSchema>["item"];

/** A completed item the turns keep (a message, a tool call); null for any other. */
const itemOf = (data: unknown): Item | null => itemSchema.safeParse(data).data?.item ?? null;

function addItem(turn: Turn, at: number, item: Item | null): void {
  if (item?.type === "agentMessage" && item.text.trim() !== "") turn.messages.push({ at, text: item.text });
  if (item?.type === "toolCall" && item.tool.endsWith(REPLY)) turn.replies.push(replyOf(at, item));
  if (item?.type === "toolCall" && item.tool.endsWith(ASK) && item.status === "completed") turn.asked += 1;
}

const REPLY = "crew_reply";
const ASK = "crew_ask_user";

/** How a crew_reply call ended, from its status and the words of its result (reply-tool.ts). */
function replyOf(at: number, { status, arguments: args, result }: Extract<Item, { type: "toolCall" }>): Reply {
  const now = z.object({ now: z.literal(true) }).safeParse(args).success;
  const said = result ?? "";
  if (status !== "completed") return { at, now, outcome: "refused", why: refusalOf(said) };
  if (said.startsWith("Sent to the user's chat")) return { at, now, outcome: "sent" };
  // why 0.61 to 0.65's "Added to your unread message" reads as sent: the note went out at once, as a row.
  if (said.startsWith("Added to your unread message")) return { at, now, outcome: "sent" };
  if (said.startsWith("Kept, not sent yet")) return { at, now, outcome: "kept" };
  return { at, now, outcome: "posted" };
}

/** Why a refusal's words say it was refused: a field too long to show, or anything else. */
function refusalOf(said: string): Refusal {
  return / (shows|runs) [\d,]+ characters/u.test(said) ? "length" : "other";
}
