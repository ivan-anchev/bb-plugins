import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import plugin from "../../../server.ts";
import { harness } from "../testing/harness.ts";
import { profileNamed } from "../testing/helpers.ts";

test("Blob avatars is the plugin's one setting, off at first, and switching it on and off again leaves every stored avatar as it was", async () => {
  const loaded = harness().load(plugin);
  const { blobAvatars, ...others } = loaded.registrations.settingsDescriptors;
  assert.deepEqual([blobAvatars?.type, blobAvatars?.default, Object.keys(others)], ["boolean", false, []]);

  await loaded.callRpc("createCoordinator", { profile: { ...profileNamed("Webhooks"), avatar: { kind: "blob", shape: "leaf", hue: "brown", expression: "neutral" } } });
  const storedAvatars = async () => z.object({ notStarted: z.array(z.object({ avatar: z.unknown() })) }).parse(await loaded.callRpc("coordinators", {})).notStarted.map(({ avatar }) => avatar);
  const before = await storedAvatars();
  assert.deepEqual(before, [{ kind: "blob", shape: "leaf", hue: "brown", expression: "neutral" }]);

  await loaded.setSettings({ blobAvatars: true });
  assert.deepEqual(await storedAvatars(), before);
  await loaded.setSettings({ blobAvatars: false });
  assert.deepEqual(await storedAvatars(), before);
});
