import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import plugin from "../../../server.ts";
import { SHAPES } from "../../model/profile/avatar.ts";
import approved from "../../model/profile/roster/approved/approved-art.json" with { type: "json" };
import { artOf } from "../../model/profile/roster/approved/art-of.ts";
import { harness } from "../testing/harness.ts";
import { newThreadRequest, profileNamed } from "../testing/helpers.ts";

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

const SIDEBAR = { kind: "plugin", pluginId: "activity-sidebar" } as const;
const answerSchema = z.object({
  coordinators: z.array(z.object({ avatar: z.object({ shape: z.enum(SHAPES), hue: z.string() }), picture: z.object({ size: z.number(), paths: z.array(z.object({ fill: z.string(), d: z.string() })) }).optional() })),
});

async function startedBeforeRobots() {
  const loaded = harness().load(plugin);
  const start = async (avatar: unknown) => {
    const { coordinatorId } = z.object({ coordinatorId: z.string() }).parse(await loaded.callRpc("createCoordinator", { profile: { ...profileNamed("Webhooks"), avatar } }));
    await loaded.callRpc("startCoordinator", { coordinatorId, request: newThreadRequest("Move the webhooks off cron") });
  };
  for (const shape of SHAPES) await start({ kind: "blob", shape, hue: approved[shape].hue, expression: "neutral" });
  const readBySidebar = async (input: { pictureSize?: number }) => answerSchema.parse(await loaded.callRpc("coordinators", input, { experimental_caller: SIDEBAR })).coordinators;
  return { loaded, readBySidebar };
}

test("another plugin asking for pictures gets each stored blob look's approved robot while Blob avatars is off, none while it's on, and the same robots once it's off again", async () => {
  const { loaded, readBySidebar } = await startedBeforeRobots();

  const robots = await readBySidebar({ pictureSize: 40 });
  assert.equal(robots.length, SHAPES.length);
  for (const { avatar, picture } of robots) {
    assert.ok(picture, `${avatar.shape} has a picture`);
    assert.deepEqual([picture.size, artOf(picture.paths, "dark"), artOf(picture.paths, "light")], [40, approved[avatar.shape].art["40 dark"], approved[avatar.shape].art["40 light"]], avatar.shape);
  }

  await loaded.setSettings({ blobAvatars: true });
  const blobs = await readBySidebar({ pictureSize: 40 });
  assert.deepEqual(blobs, robots.map(({ avatar }) => ({ avatar })));

  await loaded.setSettings({ blobAvatars: false });
  assert.deepEqual(await readBySidebar({ pictureSize: 40 }), robots);
});

test("a reader that asks for no pictures gets none", async () => {
  const { readBySidebar } = await startedBeforeRobots();
  assert.ok((await readBySidebar({})).every(({ picture }) => picture === undefined));
});
