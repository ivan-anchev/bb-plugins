import { gestures, type Moved } from "../../testing/gestures.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { coordinatorContract as contract } from "../../../contract.ts";
import { SHAPES, type Avatar } from "../../../model/profile/avatar.ts";
import { commentIdSchema } from "../../../model/feed/comment-id.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { coordinatorIdSchema } from "../../../model/role.ts";

const { CoordinatorList } = await import("../../panel/coordinator-list.tsx");
const { CommentCard } = await import("../../board/issue-tab/feed/comment-card.tsx");
const { UnfiledQuestionRow } = await import("../../board/issue/unfiled-question-row.tsx");
const { RosterMark } = await import("./roster/roster-mark.tsx");

afterEach(() => {
  cleanup();
  gestures.reset();
});

const GUARD_RAISES_ITS_SHIELD: Moved[] = [{ mark: "Guard", part: "shield", properties: ["transform"] }];

const SCOUT = { id: coordinatorIdSchema.parse("0b9c8e5d-7a3f-4e2b-9c1d-5f6a7b8c9d0e"), name: "Scout", description: "Finds flaky tests", avatar: { kind: "blob", shape: "star", hue: "blue", expression: "neutral" } } as const;
const readingScout = { experimental_rpcContract: contract, rpc: { coordinators: () => ({ coordinators: [], notStarted: [SCOUT] }) } };

async function guardRow() {
  const view = renderSlot({ component: CoordinatorList }, { ref: null, onOpen: () => {} }, readingScout);
  return { row: await view.findByRole("button", { name: /Scout/ }), name: view.getByText("Scout"), description: view.getByText("Finds flaky tests"), mark: view.container.querySelector("svg[data-mark]") ?? assert.fail("no mark") };
}

test("a pointer entering a row plays its mark's gesture once: moving inside it, or leaving and coming back while it plays, starts nothing", async () => {
  const user = userEvent.setup();
  const { name, description, mark } = await guardRow();

  await user.hover(name);
  assert.deepEqual(gestures.taken(), GUARD_RAISES_ITS_SHIELD);
  await user.hover(description);
  await user.hover(mark);
  assert.deepEqual(gestures.taken(), [], "moving inside the row");
  await user.unhover(mark);
  await user.hover(name);
  assert.deepEqual(gestures.taken(), [], "back while it plays");

  await user.unhover(name);
  gestures.finish();
  await user.hover(name);
  assert.deepEqual(gestures.taken(), GUARD_RAISES_ITS_SHIELD, "the next visit plays it again");
});

test("a pointer entering a mark that sits in no row plays it once", async () => {
  const { container } = render(createElement(RosterMark, { shape: "star", hue: "blue", size: 28 }));
  await userEvent.setup().hover(container.querySelector("svg") ?? assert.fail("no mark"));
  assert.deepEqual(gestures.taken(), GUARD_RAISES_ITS_SHIELD);
});

test("a pointer entering the manager's question on no issue plays the avatar in its row", async () => {
  const decision = { id: decisionIdSchema.parse("d1"), issueId: null, question: "Ship on Monday?", context: null, details: null, options: [], recommended: null, askedAt: 1, outcome: null, cap: null, askedBy: null };
  const view = renderSlot({ component: UnfiledQuestionRow }, { ref: null, coordinatorId: SCOUT.id, decision }, readingScout);
  await view.findByRole("button", { name: /^Scout asks you/ });
  await userEvent.setup().hover(view.getByText("Ship on Monday?"));
  assert.deepEqual(gestures.taken(), GUARD_RAISES_ITS_SHIELD);
});

test("a pointer entering the byline of the manager's comment plays the avatar in it, and entering its text plays nothing", async () => {
  const comment = { id: commentIdSchema.parse("m2"), issueId: issueIdSchema.parse("WEB-1"), author: { kind: "manager" }, text: "Capped at five.", replyTo: null, at: 1 } as const;
  const view = renderSlot({ component: CommentCard }, { coordinatorId: SCOUT.id, entry: { kind: "comment", comment }, answered: null, agents: [] }, readingScout);
  const name = await view.findByText("Scout");
  const user = userEvent.setup();
  await user.hover(view.getByText("Capped at five."));
  assert.deepEqual(gestures.taken(), []);
  await user.hover(name);
  assert.deepEqual(gestures.taken(), GUARD_RAISES_ITS_SHIELD);
});

test("a tap on a row plays its mark's gesture once", async () => {
  const { name } = await guardRow();
  await userEvent.setup().pointer({ keys: "[TouchA]", target: name });
  assert.deepEqual(gestures.taken(), GUARD_RAISES_ITS_SHIELD);
});

test("a finger that scrolls the list plays nothing, nor does the key pressed after it", async () => {
  const { row } = await guardRow();
  const finger = { pointerType: "touch" };
  fireEvent.pointerEnter(row, finger);
  fireEvent.pointerDown(row, finger);
  fireEvent.pointerCancel(row, finger);
  fireEvent.pointerLeave(row, finger);
  row.click();
  assert.deepEqual(gestures.taken(), []);
});

test("keyboard focus, and Enter on the focused row, play nothing", async () => {
  const user = userEvent.setup();
  const { row } = await guardRow();
  while (document.activeElement !== row) await user.tab();
  await user.keyboard("{Enter}");
  assert.deepEqual(gestures.taken(), []);
});

test("with Reduce motion neither a pointer nor a tap plays anything, not even the lamps", async () => {
  gestures.reduceMotion(true);
  const user = userEvent.setup();
  const { name } = await guardRow();
  await user.hover(name);
  await user.pointer({ keys: "[TouchA]", target: name });
  assert.deepEqual(gestures.taken(), []);
});

const SMALLEST_THAT_MOVES: Record<Avatar["shape"], 16 | 20 | 28> = {
  circle: 20,
  pebble: 20,
  squircle: 28,
  capsule: 28,
  triangle: 16,
  diamond: 16,
  hexagon: 28,
  star: 16,
  cloud: 16,
  droplet: 28,
  heart: 20,
  ghost: 16,
  cat: 20,
  bear: 16,
  bunny: 20,
  amoeba: 28,
  flower: 20,
  clover: 16,
  leaf: 20,
  gem: 20,
  bubble: 20,
};

for (const shape of SHAPES) {
  const smallest = SMALLEST_THAT_MOVES[shape];
  test(`${shape}'s mark moves from ${smallest}px, by transform and opacity alone, and below that only its lamps brighten`, async () => {
    async function visited(size: number): Promise<Moved[]> {
      const { container } = render(createElement(RosterMark, { shape, hue: "blue", size }));
      await userEvent.setup().hover(container.querySelector("svg") ?? assert.fail("no mark"));
      return gestures.taken();
    }

    const moved = await visited(smallest);
    assert.ok(moved.some(({ part }) => part !== "glow"), "a part of it moves");
    for (const { properties } of moved) assert.deepEqual(properties.filter((property) => !["transform", "transformOrigin", "opacity"].includes(property)), []);

    const tooSmall = await visited(smallest - 4);
    assert.ok(tooSmall.length > 0, "its lamps brighten");
    for (const { part, properties } of tooSmall) assert.deepEqual([part, properties], ["glow", ["opacity"]]);
  });
}
