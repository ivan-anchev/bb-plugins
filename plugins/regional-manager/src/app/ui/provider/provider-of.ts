import { experimental_useProviders as useProviders, type ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";

export type Provider = { icon: ExperimentalProviderIconProps["provider"]; name: string | null };

export function useProviderOf(): (providerId: string) => Provider {
  const { providers } = useProviders();
  return (providerId) => {
    const listed = providers.find(({ id }) => id === providerId);
    return listed === undefined ? { icon: { id: providerId }, name: null } : { icon: listed, name: listed.displayName };
  };
}
