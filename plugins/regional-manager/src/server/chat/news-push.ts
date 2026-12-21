// A push for a message of news the relay shows into a turn a question card holds open. bb pushes a
// chat's message as its turn ends (bb 0.52's push-notifications plugin, on thread.idle), and that
// turn ends only as the card settles, so the message would get none: this asks the push plugin to
// send one, as bb's own reads, titled with the chat's title, the summary as its body, opening the chat.
import { z } from "zod";

/** The plugin that sends bb's pushes, and its method that sends one at once. */
const PUSH_PLUGIN = "push-notifications";
const SEND = "notifications.send";

/** The parts of bb a push uses: the chat's title, and the push plugin's RPC. */
export type PushBb = {
  sdk: {
    threads: { get(args: { threadId: string }): Promise<{ title: string | null }> };
    plugins: { callRpc<T>(args: { pluginId: string; method: string; input: { title: string; body: string; threadId: string }; outputSchema: z.ZodType<T>; signal?: AbortSignal }): Promise<T> };
  };
};

/** Pushes `body` for the chat `threadId`, as its message: rejected with bb's reason when the push plugin is off or refuses it. */
export async function pushNews(bb: PushBb, threadId: string, body: string, signal: AbortSignal): Promise<void> {
  const { title } = await bb.sdk.threads.get({ threadId });
  // why a name for none: bb's push plugin requires a title, and a chat bb never titled still opens as the manager's.
  await bb.sdk.plugins.callRpc({ pluginId: PUSH_PLUGIN, method: SEND, input: { title: title ?? "Regional manager", body, threadId }, outputSchema: sentSchema, signal });
}

/** The push plugin's answer: the channels it reached (bb 0.52). */
const sentSchema = z.object({ ok: z.literal(true), channels: z.array(z.string()) });
