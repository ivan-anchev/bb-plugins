// Which providers a manager can have a chat on. One desk provider per backing provider: a server
// bridge's listModels is asked with no thread, so a desk can offer only one provider's models, and a
// chat's picker must offer its work thread's.
import type { PluginProviderDeclaration } from "@get-bb/plugin-sdk";

type ReasoningLevels = PluginProviderDeclaration["capabilities"]["reasoningLevels"];

/**
 * The providers whose managers get a chat: the two the user runs managers on. One line adds another.
 * `reasoningLevels`: the levels bb's own provider declares (bb 0.52), which its desk declares too: bb
 * refuses a desk thread on a level its desk doesn't, and a chat starts on its manager's.
 */
export const CHAT_PROVIDERS: readonly { id: string; name: string; reasoningLevels: ReasoningLevels }[] = [
  { id: "claude-code", name: "Claude Code", reasoningLevels: ["low", "medium", "high", "xhigh", "ultracode", "max"] },
  { id: "codex", name: "Codex", reasoningLevels: ["none", "low", "medium", "high", "xhigh", "max", "ultra"] },
];

export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

/** The reasoning levels below Medium, which no manager runs on: the user runs no real work on low. */
const BELOW_MEDIUM: ReadonlySet<string> = new Set(["none", "minimal", "low"]);

/** Whether a manager may run on `level`, as the chat's picker offers and its relay passes on: Medium or higher. */
export const isManagerLevel = (level: string): boolean => !BELOW_MEDIUM.has(level);

/** The desk provider's id. why namespaced: bb's provider ids are global, and threads keep theirs for good. */
export const deskIdOf = (backing: ChatProvider): string => `rm-chat-${backing.id}`;

/** The provider a manager on `providerId` gets its chat in front of; null: none, and the manager keeps one thread. */
export const backingOf = (providerId: string): ChatProvider | null => CHAT_PROVIDERS.find(({ id }) => id === providerId) ?? null;

/** Why the chat of a manager started in it can't close before its work thread starts, which it would close to: said by the switch, and by the server as it refuses. */
export const CHAT_STAYS = "This manager started in its chat and hasn't read a message yet, so its chat stays on until your first message there reaches it.";

/** Why a manager on `provider` (its name) can't have a chat: said by the switch, and by the server as it refuses one. */
export const noChatOn = (provider: string): string => `A manager on ${provider} can't have a chat yet: chats run in front of ${CHAT_PROVIDERS.map(({ name }) => name).join(" and ")} managers.`;
