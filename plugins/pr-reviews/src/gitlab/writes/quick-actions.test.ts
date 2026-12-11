import assert from "node:assert/strict";
import { test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { refuseQuickActions } from "./quick-actions.ts";

const refused: [string, string][] = [
  ["/merge", "/merge"],
  ["/approve", "/approve"],
  ["/Approve x", "/Approve"],
  ["/aßign me", "/aßign"],
  ["/label ~a", "/label"],
  ["text\n/close", "/close"],
  ["text\n\r/close", "/close"],
];

for (const [body, command] of refused) {
  test(`${JSON.stringify(body)} is refused, naming ${command}`, () => {
    assert.throws(
      () => refuseQuickActions(body),
      (error) => error instanceof Refusal && error.message === `GitLab would run \`${command}\` as a quick action. Indent the line or put it in backticks.`,
    );
  });
}

for (const body of ["//x", "/usr/bin/x", "/** doc */", " /merge", "`/merge`", "a\r/merge"]) {
  test(`${JSON.stringify(body)} passes`, () => {
    assert.doesNotThrow(() => refuseQuickActions(body));
  });
}
