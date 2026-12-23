import "../../../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { buildActivity } from "../../../model/activity.ts";
import { COORDINATORS, MOVING_COORDINATORS, PICTURED_COORDINATORS, project, thread } from "../../../model/fixtures.ts";
import { coordinatorsReadSchema } from "../../../model/manager-look.ts";

// A robot's hover gesture in the Managers view: the pointer entering its row or tile plays the keyframes
// the Regional Manager plugin sent, once; nothing plays without them, on a touch, or with Reduce motion.

type Played = { part: string | undefined; frames: unknown; timing: unknown };
let played: Played[] = [];
const playing = new Set<Element>();
let reduceMotion = false;

// why stubs: jsdom has no Web Animations. Each animation runs until `finish`, as a browser's does for its length.
Object.defineProperty(Element.prototype, "animate", {
  configurable: true,
  value(this: SVGElement, frames: unknown, timing: unknown) {
    playing.add(this);
    played.push({ part: this.dataset.part, frames, timing });
  },
});
Object.defineProperty(Element.prototype, "getAnimations", {
  configurable: true,
  value(this: Element) {
    return [...playing].filter((node) => this.contains(node));
  },
});
Object.assign(globalThis, { matchMedia: () => ({ get matches() { return reduceMotion; }, addEventListener() {}, removeEventListener() {} }) });
const finish = () => playing.clear();
const taken = () => played.splice(0);

const { SidebarViews } = await import("../sidebar-views.tsx");

afterEach(() => {
  cleanup();
  finish();
  taken();
  reduceMotion = false;
});

const THREADS = [thread("thr_pr", { originPluginId: "regional-manager", createdAt: 1, isPinned: true, pinSortKey: "a" }), thread("thr_sb", { originPluginId: "regional-manager", createdAt: 2 })];

function managersView(answer: unknown, { compact = false } = {}) {
  const looks = coordinatorsReadSchema.parse(answer).coordinators;
  const { managers } = buildActivity({ threads: THREADS, projects: [project("prj_a", "bb-plugins")], sleeps: new Map(), held: new Set(), now: 0, activeThreadId: null, filter: null, looks, lines: [] });
  const { container } = renderSlot({ component: SidebarViews }, { managers, underWaySince: null, view: "managers", onView: () => {}, onNavigate: () => {}, managersCompact: compact, options: { managers: null, threads: null }, threads: () => null });
  const found = (selector: string) => container.querySelector(selector) ?? assert.fail(`no ${selector}`);
  return { row: found(".as-manager"), tile: found(".as-pin") };
}

const enter = (item: Element, pointerType = "mouse") => fireEvent.pointerEnter(item, { pointerType });
const leave = (item: Element) => fireEvent.pointerLeave(item, { pointerType: "mouse" });

const [LARGE, SMALL] = MOVING_COORDINATORS.coordinators[0].picture.gestures.map(({ moves }) => moves.map(({ part, frames, ms, after }) => ({ part, frames, timing: { duration: ms, delay: after } })));

test("the pointer entering a manager's row or tile plays its gesture as it was sent, once a visit", () => {
  const { row, tile } = managersView(MOVING_COORDINATORS);
  for (const item of [row, tile]) {
    enter(item);
    assert.deepEqual(taken(), LARGE);
    leave(item);
    assert.equal(playing.size, LARGE.length, "leaving early lets it ease back to rest");
    enter(item);
    assert.deepEqual(taken(), [], "coming back while it plays starts nothing");
    leave(item);
    finish();
    enter(item);
    assert.deepEqual(taken(), LARGE, "the next visit plays it again");
    leave(item);
    finish();
  }
});

test("a compact row's smaller robot plays the gesture sent for its size", () => {
  const { row } = managersView(MOVING_COORDINATORS, { compact: true });
  enter(row);
  assert.deepEqual(taken(), SMALL);
});

test("a robot at rest shows its parts and hides its glow", () => {
  const { row } = managersView(MOVING_COORDINATORS);
  const parts = Array.from(row.querySelectorAll("[data-part]"), (part) => [part.getAttribute("data-part"), part.getAttribute("opacity")]);
  assert.deepEqual(parts, [["whole", "1"], ["arm", "1"], ["glow", "0"]]);
});

test("a touch plays nothing, nor does the pointer with Reduce motion on", () => {
  const { row } = managersView(MOVING_COORDINATORS);
  enter(row, "touch");
  assert.deepEqual(taken(), []);
  cleanup();

  reduceMotion = true;
  enter(managersView(MOVING_COORDINATORS).row);
  assert.deepEqual(taken(), []);
});

test("an older Regional Manager plugin's robot, sent without gestures, is drawn and stays still", () => {
  const { row } = managersView(PICTURED_COORDINATORS);
  const drawn = Array.from(row.querySelectorAll(".as-avatar-picture path"), (path) => ({ fill: path.getAttribute("fill"), d: path.getAttribute("d") }));
  assert.deepEqual(drawn, PICTURED_COORDINATORS.coordinators[1].picture.paths);
  enter(row);
  assert.deepEqual(taken(), []);
});

test("a manager sent no picture, as under Blob avatars, plays no gesture", () => {
  const { row } = managersView(COORDINATORS);
  assert.equal(row.querySelector(".as-avatar-picture"), null);
  enter(row);
  assert.deepEqual(taken(), []);
});
