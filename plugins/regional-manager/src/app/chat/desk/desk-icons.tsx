// A manager's chat runs on a desk provider (server/chat/desk.ts), which has no mark of its own: bb draws
// each desk as its backing provider's logo, the one a thread on Claude Code or Codex shows, in the
// chat's model picker and wherever else it draws a provider's mark.
import { experimental_ProviderIcon as ProviderIcon, type PluginProviderIconRegistration } from "@get-bb/plugin-sdk/app";
import { CHAT_PROVIDERS, deskIdOf, type ChatProvider } from "../../../model/chat/desks.ts";
import { useProviderOf } from "../../ui/provider/provider-of.ts";

/** One registration per desk, drawing its backing provider's logo. */
export const deskIcons: readonly PluginProviderIconRegistration[] = CHAT_PROVIDERS.map((backing) => ({
  providerKind: "agent",
  providerId: deskIdOf(backing),
  icon: ({ className }) => <BackingLogo backing={backing} className={className} />,
}));

/**
 * The backing provider's logo, as bb draws it from its directory record: its logo asset or glyph, in
 * the ink of the surface it sits on. why not its tint: bb's model picker draws the backing's logo
 * untinted, and an inner tint would override the picker's ink.
 */
function BackingLogo({ backing, className }: { backing: ChatProvider; className?: string }) {
  const { icon } = useProviderOf()(backing.id);
  return <ProviderIcon providerKind="agent" provider={{ ...icon, strings: null }} className={className} aria-hidden />;
}
