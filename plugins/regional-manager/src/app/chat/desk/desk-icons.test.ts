import "../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { PluginProvidersState } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup } from "@testing-library/react";
import { PROVIDERS } from "../../test-sidebar.ts";

// A manager's chat runs on a desk provider, which bb draws through the plugin's provider-icon slot:
// each desk is drawn as its backing provider's logo, from bb's directory record, in the ink of the
// surface it sits on, as bb's model picker draws the backing provider's own.

const { providerIcons } = await loadPluginApp(() => import("../../../../app.tsx"));

afterEach(cleanup);

const logoOf = (id: string) => `/api/v1/system/providers/${id}/logo?h=1`;
/** bb's directory as it lists the backing providers: each with its logo asset and no glyph, Claude Code's with its tint too. */
const directory: PluginProvidersState["providers"] = PROVIDERS.map(({ icon: _glyph, ...provider }) => ({
  ...provider,
  logoUrl: logoOf(provider.id),
  strings: provider.id === "claude-code" ? { signInHint: "", expiredHint: "", installUrl: "", iconTint: { light: "#D97757", dark: "#D97757" } } : undefined,
}));

/** The mark the plugin registered for agent provider `providerId`, as bb renders it. */
function renderMark(providerId: string) {
  const registration = providerIcons.find((icon) => icon.providerKind === "agent" && icon.providerId === providerId);
  assert.ok(registration, `no mark registered for ${providerId}`);
  return renderSlot({ component: registration.icon }, { className: "size-full" }, { providers: { status: "ready", providers: directory } }).container;
}

for (const [deskId, backingId] of [
  ["rm-chat-claude-code", "claude-code"],
  ["rm-chat-codex", "codex"],
] as const) {
  test(`${deskId} is drawn as ${backingId}'s logo, in the surface's ink`, () => {
    const mark = renderMark(deskId);
    const logos = [...mark.querySelectorAll<HTMLElement>("[data-provider-logo]")].map((logo) => logo.dataset["providerLogo"]);
    assert.deepEqual(logos, [logoOf(backingId)]);
    assert.equal(mark.querySelector("[data-provider-tint]"), null);
  });
}
