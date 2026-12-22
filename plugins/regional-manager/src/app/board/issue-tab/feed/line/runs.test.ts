import assert from "node:assert/strict";
import { test } from "node:test";
import { agentIdSchema } from "../../../../../model/agent/agent.ts";
import { commentIdSchema } from "../../../../../model/feed/comment-id.ts";
import type { Entry, Filter } from "../../../../../model/feed/entry.ts";
import { FEED, id } from "../../../../testing/test-tab.ts";
import { activityOf } from "./runs.ts";

// An issue's Activity laid out: cards on their own, the quiet rows between two cards on their own
// when one, else folded together as a run, keyed so a run keeps its key as it grows.

const A1 = agentIdSchema.parse("a1");
const round = FEED.entries.find((entry) => entry.kind === "round") ?? assert.fail("no round in FEED");
const decision: Entry = { kind: "decision", decision: { kind: "recorded", text: "Ship it Monday.", at: 3_500 } };
const comment: Entry = { kind: "comment", comment: { id: commentIdSchema.parse("m1"), issueId: id("WEB-1"), at: 3_600, text: "Cap at five.", replyTo: null, author: { kind: "user" } } };
const started = (at: number): Entry => ({ kind: "agent-started", at, agentId: A1 });
const moved = (at: number): Entry => ({ kind: "moved", at, status: "reviewing" });
const unblocked = (at: number): Entry => ({ kind: "unblocked", at, by: id("WEB-7") });

/** The layout by kind, each run as the kinds of its rows. */
const shape = (entries: readonly Entry[], filter: Filter = "all") =>
  activityOf(entries, filter).map((item) => (item.kind === "run" ? item.rows.map(({ entry }) => entry.kind) : `${item.kind}:${item.entry.kind}`));

test("two or more quiet entries in a row fold into one run, oldest first; one between two cards stays a row", () => {
  const entries = [started(1_000), moved(1_100), unblocked(1_200), round, moved(3_100), decision, started(3_550), moved(3_560)];
  assert.deepEqual(shape(entries), [["agent-started", "moved", "unblocked"], "card:round", "row:moved", "card:decision", ["agent-started", "moved"]]);
});

test("rounds, decisions and comments are never folded, however many come in a row", () => {
  assert.deepEqual(shape([round, decision, comment]), ["card:round", "card:decision", "card:comment"]);
  assert.deepEqual(shape([moved(900), round, decision, comment, moved(3_700)]), ["row:moved", "card:round", "card:decision", "card:comment", "row:moved"]);
});

test("the layout is of what the filter shows: All folds the rows between cards, Rounds and the Discussion show cards alone", () => {
  const entries = [started(1_000), round, moved(3_100), unblocked(3_200), decision, moved(3_550), comment];
  assert.deepEqual(shape(entries, "all"), ["row:agent-started", "card:round", ["moved", "unblocked"], "card:decision", "row:moved", "card:comment"]);
  assert.deepEqual(shape(entries, "rounds"), ["card:round"]);
  assert.deepEqual(shape(entries, "discussion"), ["card:decision", "card:comment"]);
});

test("a run keeps its key as rows join its end, and its rows keep theirs, two of a kind at one moment apart", () => {
  const before = activityOf([round, moved(3_100), moved(3_100)], "all");
  const after = activityOf([round, moved(3_100), moved(3_100), unblocked(3_200)], "all");
  const run = (items: typeof before) => items.find((item) => item.kind === "run") ?? assert.fail("no run");
  assert.equal(run(after).key, run(before).key);
  const keys = run(after).rows.map(({ key }) => key);
  assert.equal(new Set(keys).size, 3, "every row its own key");
  assert.deepEqual(keys.slice(0, 2), run(before).rows.map(({ key }) => key));
});

test("a run keeps its key when an entry lands before it", () => {
  const before = activityOf([round, moved(3_100), unblocked(3_200)], "all");
  const after = activityOf([started(900), round, moved(3_100), unblocked(3_200)], "all");
  assert.equal(after.at(-1)?.key, before.at(-1)?.key);
});
