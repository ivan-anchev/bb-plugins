import { z } from "zod";

export type Role = "one-thread" | "chat" | "work";

export type By = "user" | "wake" | "agent";

type Refusal = "length" | "other";

export type Reply = { at: number; now: boolean } & ({ outcome: "posted" | "sent" | "kept" } | { outcome: "refused"; why: Refusal });

export type Said = { at: number; text: string };

export type Turn = { seq: number; at: number; by: By; messages: Said[]; replies: Reply[]; asked: number };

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

export const eventSchema = z.object({ seq: z.number(), createdAt: z.number(), type: z.string(), data: z.unknown() });
export type Event = z.infer<typeof eventSchema>;

const requestSchema = z.object({
  initiator: z.string(),
  originPluginId: z.string().nullish(),
  input: z.array(z.object({ visibility: z.string().optional() })).default([]),
});
type Request = z.infer<typeof requestSchema>;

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
  parentToolCallId: z.never().optional(),
  item: z.discriminatedUnion("type", [
    z.object({ type: z.literal("agentMessage"), text: z.string() }),
    z.object({ type: z.literal("toolCall"), tool: z.string(), status: z.string(), arguments: z.unknown(), result: z.string().nullish() }),
  ]),
});
type Item = z.infer<typeof itemSchema>["item"];

const itemOf = (data: unknown): Item | null => itemSchema.safeParse(data).data?.item ?? null;

function addItem(turn: Turn, at: number, item: Item | null): void {
  if (item?.type === "agentMessage" && item.text.trim() !== "") turn.messages.push({ at, text: item.text });
  if (item?.type === "toolCall" && item.tool.endsWith(REPLY)) turn.replies.push(replyOf(at, item));
  if (item?.type === "toolCall" && item.tool.endsWith(ASK) && item.status === "completed") turn.asked += 1;
}

const REPLY = "crew_reply";
const ASK = "crew_ask_user";

function replyOf(at: number, { status, arguments: args, result }: Extract<Item, { type: "toolCall" }>): Reply {
  const now = z.object({ now: z.literal(true) }).safeParse(args).success;
  const said = result ?? "";
  if (status !== "completed") return { at, now, outcome: "refused", why: refusalOf(said) };
  if (said.startsWith("Sent to the user's chat")) return { at, now, outcome: "sent" };
  if (said.startsWith("Added to your unread message")) return { at, now, outcome: "sent" };
  if (said.startsWith("Kept, not sent yet")) return { at, now, outcome: "kept" };
  return { at, now, outcome: "posted" };
}

function refusalOf(said: string): Refusal {
  return / (shows|runs) [\d,]+ characters/u.test(said) ? "length" : "other";
}
