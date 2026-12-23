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

const pathSentSchema = z.strictObject({ fill: z.string(), d: z.string(), outline: z.number().optional() });
const partSentSchema = z.strictObject({
  part: z.string(),
  opacity: z.number(),
  get paths(): z.ZodArray<z.ZodUnion<[typeof partSentSchema, typeof pathSentSchema]>> {
    return z.array(z.union([partSentSchema, pathSentSchema]));
  },
});
const frameSentSchema = z.strictObject({ transform: z.string().optional(), transformOrigin: z.string().optional(), opacity: z.number().optional(), easing: z.string().optional(), offset: z.number().optional() });
const moveSentSchema = z.strictObject({ part: z.string(), ms: z.number(), after: z.number(), frames: z.array(frameSentSchema) });
const movingSentSchema = z.strictObject({ size: z.number(), paths: partSentSchema.shape.paths, gestures: z.array(z.strictObject({ smallestSize: z.number(), moves: z.array(moveSentSchema) })) });
const movingAnswerSchema = z.object({ coordinators: z.array(z.object({ avatar: z.object({ shape: z.enum(SHAPES) }), picture: movingSentSchema.optional() })) });
type PieceSent = z.infer<typeof partSentSchema>["paths"][number];

const partsIn = (pieces: readonly PieceSent[]): string[] => pieces.flatMap((piece) => ("part" in piece ? [piece.part, ...partsIn(piece.paths)] : []));
const seenAtRest = (pieces: readonly PieceSent[]): { fill: string; d: string }[] => pieces.flatMap((piece) => ("part" in piece ? (piece.opacity === 0 ? [] : seenAtRest(piece.paths)) : [piece]));

test("another plugin asking for gestures gets the same robots at rest, each with a gesture that moves parts of its own and one that only lights its lamps, and none while Blob avatars is on", async () => {
  const { loaded, readBySidebar } = await startedBeforeRobots();
  const readMoving = async () => movingAnswerSchema.parse(await loaded.callRpc("coordinators", { pictureSize: 40, gestures: true }, { experimental_caller: SIDEBAR })).coordinators;

  const still = await readBySidebar({ pictureSize: 40 });
  const moving = await readMoving();
  assert.equal(moving.length, SHAPES.length);
  moving.forEach(({ avatar, picture }, i) => {
    assert.ok(picture, `${avatar.shape} has a picture`);
    assert.deepEqual(seenAtRest(picture.paths), still[i].picture?.paths, `${avatar.shape} at rest`);
    const [full, lampsAlone] = picture.gestures;
    const parts = partsIn(picture.paths);
    for (const { part, frames } of [...full.moves, ...lampsAlone.moves]) {
      assert.ok(parts.includes(part), `${avatar.shape} has the ${part} it moves`);
      assert.deepEqual({ ...frames[0], easing: undefined }, { ...frames.at(-1), easing: undefined }, `${avatar.shape}'s ${part} ends where it began`);
    }
    assert.ok(full.moves.some(({ part }) => part !== "glow"), `${avatar.shape} moves`);
    assert.deepEqual([lampsAlone.smallestSize, lampsAlone.moves.map(({ part }) => part)], [0, ["glow"]]);
  });

  await loaded.setSettings({ blobAvatars: true });
  assert.ok((await readMoving()).every(({ picture }) => picture === undefined));
});

test("Guard's gesture is sent as its shield rising and coming home, from 16px", async () => {
  const { loaded } = await startedBeforeRobots();
  const { coordinators } = movingAnswerSchema.parse(await loaded.callRpc("coordinators", { pictureSize: 36, gestures: true }, { experimental_caller: SIDEBAR }));
  const [gesture] = coordinators.find(({ avatar }) => avatar.shape === "star")?.picture?.gestures ?? assert.fail("no Guard");
  const [{ part, ms, after, frames }, ...others] = gesture.moves;
  assert.deepEqual([gesture.smallestSize, part, ms, after, others], [16, "shield", 460, 0, []]);
  const heights = frames.map(({ transform }) => Number(/^translate\(-?[\d.]+px,(-?[\d.]+)px\)$/.exec(transform ?? "")?.[1]));
  assert.deepEqual([heights[0], heights[2]], [0, 0]);
  assert.ok(heights[1] < 0, "up");
});
