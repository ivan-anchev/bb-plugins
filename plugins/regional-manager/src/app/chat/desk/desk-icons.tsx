import { experimental_ProviderIcon as ProviderIcon, type PluginProviderIconRegistration } from "@get-bb/plugin-sdk/app";
import { CHAT_PROVIDERS, deskIdOf, type ChatProvider } from "../../../model/chat/desks.ts";
import { useProviderOf } from "../../ui/provider/provider-of.ts";

export const deskIcons: readonly PluginProviderIconRegistration[] = CHAT_PROVIDERS.map((backing) => ({
  providerKind: "agent",
  providerId: deskIdOf(backing),
  icon: ({ className }) => <BackingLogo backing={backing} className={className} />,
}));

function BackingLogo({ backing, className }: { backing: ChatProvider; className?: string }) {
  const { icon } = useProviderOf()(backing.id);
  return <ProviderIcon providerKind="agent" provider={{ ...icon, strings: null }} className={className} aria-hidden />;
}
