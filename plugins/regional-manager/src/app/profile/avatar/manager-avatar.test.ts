import "../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { avatarSchema, HUES, SHAPES, type Avatar } from "../../../model/profile/avatar.ts";
import approved from "./roster/approved-art.json" with { type: "json" };

const { ManagerAvatar } = await import("./manager-avatar.tsx");
const { RosterMark } = await import("./roster/roster-mark.tsx");

afterEach(cleanup);

const storedLook = (shape: Avatar["shape"]): Readonly<Avatar> => Object.freeze(avatarSchema.parse({ kind: "blob", shape, hue: approved[shape].hue, expression: "neutral" }));

const svgIn = (container: Element): SVGSVGElement => container.querySelector("svg") ?? assert.fail("no picture");

function drawn(avatar: Avatar, size: "xs" | "sm" | "lg", settings: Record<string, boolean> = {}) {
  return svgIn(renderSlot({ component: ManagerAvatar }, { avatar, size }, { settings }).container);
}

const SCHEMES = ["dark", "light"] as const;

function artOf(svg: SVGSVGElement, scheme: (typeof SCHEMES)[number]): string {
  const strokes = [...svg.querySelectorAll('path:not([data-part="glow"])')].flatMap((path) => {
    const fill = path.getAttribute("fill")?.replace(/light-dark\((\S+), (\S+)\)/, scheme === "light" ? "$1" : "$2");
    return (path.getAttribute("d") ?? "").split(/(?=M)/).map((outline) => `${fill}${outline}`);
  });
  return createHash("sha256").update(strokes.join("\n")).digest("hex").slice(0, 16);
}

for (const shape of SHAPES) {
  const { file, hue, art } = approved[shape];
  test(`stored ${shape} in ${hue} draws roster/${file}`, () => {
    const stored = storedLook(shape);
    const before = JSON.stringify(stored);

    const pictured = { 20: drawn(stored, "xs"), 28: drawn(stored, "sm"), 40: drawn(stored, "lg"), 96: svgIn(render(createElement(RosterMark, { ...stored, size: 96 })).container) };

    for (const size of [20, 28, 40, 96] as const) {
      const svg = pictured[size];
      assert.equal(`${svg.dataset.mark?.toLowerCase()}.svg`, file);
      assert.deepEqual([svg.getAttribute("width"), svg.getAttribute("height")], [`${size}`, `${size}`]);
      for (const scheme of SCHEMES) assert.equal(artOf(svg, scheme), art[`${size} ${scheme}`], `its approved art at ${size}px on ${scheme}`);
    }
    assert.equal(JSON.stringify(stored), before, "the stored record is as it was");
  });
}

test("Blob avatars switches every shape to the blob in its stored hue, and off again to the same robot, from one stored record", () => {
  for (const shape of SHAPES) {
    const stored = storedLook(shape);

    const robot = drawn(stored, "sm").outerHTML;
    const blob = drawn(stored, "sm", { blobAvatars: true });
    const robotAgain = drawn(stored, "sm", { blobAvatars: false }).outerHTML;

    assert.equal(blob.dataset.mark, undefined, `${shape} is no robot`);
    assert.ok(blob.querySelector(`[fill="${HUES[stored.hue]}"]`), `${shape}'s blob is ${stored.hue}`);
    assert.equal(robotAgain, robot);
  }
});
