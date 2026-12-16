// Which providers a manager can have a chat on. One desk provider per backing provider: a server
// bridge's listModels is asked with no thread, so a desk can offer only one provider's models, and a
// chat's picker must offer its work thread's.

/** The providers whose managers get a chat: the two the user runs managers on. One line adds another. */
export const CHAT_PROVIDERS = [
  { id: "claude-code", name: "Claude Code" },
  { id: "codex", name: "Codex" },
] as const;

export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

/** The desk provider's id. why namespaced: bb's provider ids are global, and threads keep theirs for good. */
export const deskIdOf = (backing: ChatProvider): string => `rm-chat-${backing.id}`;

/** The provider a manager on `providerId` gets its chat in front of; null: none, and the manager keeps one thread. */
export const backingOf = (providerId: string): ChatProvider | null => CHAT_PROVIDERS.find(({ id }) => id === providerId) ?? null;
