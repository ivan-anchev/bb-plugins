import type { PluginProviderDeclaration } from "@get-bb/plugin-sdk";

type ReasoningLevels = PluginProviderDeclaration["capabilities"]["reasoningLevels"];

export const CHAT_PROVIDERS: readonly { id: string; name: string; reasoningLevels: ReasoningLevels }[] = [
  { id: "claude-code", name: "Claude Code", reasoningLevels: ["low", "medium", "high", "xhigh", "ultracode", "max"] },
  { id: "codex", name: "Codex", reasoningLevels: ["none", "low", "medium", "high", "xhigh", "max", "ultra"] },
];

export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

const BELOW_MEDIUM: ReadonlySet<string> = new Set(["none", "minimal", "low"]);

export const isManagerLevel = (level: string): boolean => !BELOW_MEDIUM.has(level);

export const deskIdOf = (backing: ChatProvider): string => `rm-chat-${backing.id}`;

export const backingOf = (providerId: string): ChatProvider | null => CHAT_PROVIDERS.find(({ id }) => id === providerId) ?? null;

export const CHAT_STAYS = "This manager started in its chat and hasn't read a message yet, so its chat stays on until your first message there reaches it.";

export const noChatOn = (provider: string): string => `A manager on ${provider} can't have a chat yet: chats run in front of ${CHAT_PROVIDERS.map(({ name }) => name).join(" and ")} managers.`;
