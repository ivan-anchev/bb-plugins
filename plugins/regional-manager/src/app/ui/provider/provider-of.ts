// A provider as bb's provider directory lists it, for ProviderIcon to draw and a reader to name.
import { experimental_useProviders as useProviders, type ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";

/** A provider as ProviderIcon reads it, and its name (null: bb's directory doesn't list it, or not yet). */
export type Provider = { icon: ExperimentalProviderIconProps["provider"]; name: string | null };

/** A provider by its id, from bb's provider directory; its id alone while the directory doesn't list it, as Activity Sidebar's AgentMark does. */
export function useProviderOf(): (providerId: string) => Provider {
  const { providers } = useProviders();
  return (providerId) => {
    const listed = providers.find(({ id }) => id === providerId);
    return listed === undefined ? { icon: { id: providerId }, name: null } : { icon: listed, name: listed.displayName };
  };
}
